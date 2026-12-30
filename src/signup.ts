import { invoke } from "./blasto-runtime.ts";
import type { KeyValues } from "./adapters/storage.ts";
import { random } from "./auth.ts";
import { check, choice, date, email, Failure, num, str, type Body } from "./input.ts";
import { normalizeLanguage, type Language } from "./languages.ts";
import { translate } from "./i18n.ts";
import { formatDateTime } from "./datetime.ts";
import { day } from "./licensing.ts";
import { call, flag, millis, read, recall, rule } from "./rules.ts";

/** The operation of a signup request, as named in blasto/routes.blasto. */
export type SignupRoute = { operation: string; group: string; id: string; action: string };
const states = ["pending", "approved", "declined", "archived"] as const;
type SignupInvite = {
  id: string;
  code: string;
  max_uses: number;
  uses_count: number;
  expires_at: string | null;
  revoked_at?: string;
  note: string;
  email?: string;
  waitlist_id?: string;
  created_at: string;
  redemptions: {
    redeemed_at: string;
    email?: string;
    username?: string;
    product?: string;
    tenant_id?: string;
  }[];
};
export type Entry = {
  id: string;
  name: string;
  email: string;
  company: string;
  use_case: string;
  language: Language;
  source: string;
  status: typeof states[number];
  created_at: string;
  updated_at: string;
  note?: string;
  invite_id?: string;
  invite_code?: string;
};
const optional = (value: unknown) => value === undefined ? undefined : str(value);
function expiry(b: Body, previous: string | null = null) {
  if (b.expires_in_days !== undefined) {
    check(b.expires_at === undefined);
    return new Date(Date.now() + day * num(b.expires_in_days, 1, 36500)).toISOString();
  }
  if (b.expires_at === undefined) return previous;
  if (b.expires_at !== null) rule("field.dated", str(b.expires_at));
  return date(b.expires_at);
}

// Expiry sorts first so each request can reclaim stale counters in bounded work.
function charge(s: KeyValues, name: string, subject: string) {
  const now = Date.now();
  const { key, end, limit } = read<{ key: string; end: number; limit: number }>("limit.window", now, name, subject);
  const count = s.get<number>(key) ?? 0;
  const retry = Number(call("limit.retry", count, limit, end, now));
  if (!retry) s.put(key, count + 1);
  return retry;
}
/** Removes ended counters and tells whether others remain. */
export function reclaim(s: KeyValues, limit?: number) {
  for (const [key] of Array.from(s.list({ prefix: "signup-rate:", limit }))) {
    if (!flag("limit.ended", key, Date.now())) return true;
    s.delete(key);
  }
  return false;
}
// Throw outside the transaction so that the count is kept.
export function throttle(s: KeyValues, atomic: <T>(fn: () => T) => T, name: string, subject: string) {
  const retry = atomic(() => {
    reclaim(s, 8);
    return charge(s, name, subject);
  });
  if (retry) throw new Failure("RATE_LIMITED", 429, retry);
}
/** Alerts are saved with their entry and stay here until they are delivered. */
export const alerts = "waitlist-alert:";
/** Waitlist entries of this address that are pending or were invited. */
export function waitlisted(s: KeyValues, address: string) {
  return Array.from(s.list<Entry>({ prefix: "waitlist:" }), ([, entry]) => entry)
    .filter((entry) => entry.email === address && recall("signup.waiting", entry.status) === "true");
}
function save(s: KeyValues, request: Entry) {
  s.put("waitlist:" + request.id, request);
  s.put("pending-email:" + request.email, request.id);
  const marker = "waitlist-alerted:" + request.email;
  if (s.get(marker)) return;
  s.put(marker, true);
  s.put(alerts + request.id, [
    translate(request.language, "waitAlert"),
    translate(request.language, "waitDetails", { ...request }),
  ]);
}
function pending(s: KeyValues, address: string) {
  const id = s.get<string>("pending-email:" + address);
  return id ? s.get<Entry>("waitlist:" + id) : undefined;
}
/** Signups that wait for the database, in the object that holds them. */
export const heldSignups = (s: KeyValues) =>
  Array.from(s.list<Entry>({ prefix: "waitlist:", limit: Number(recall("limit.held")) }), ([, entry]) => entry);
/** Forgets a copied signup unless a newer submission replaced it meanwhile. */
export function release(s: KeyValues, { id, email, updated_at }: Entry) {
  if (s.get<Entry>("waitlist:" + id)?.updated_at !== updated_at) return;
  for (const key of ["waitlist:" + id, "pending-email:" + email, "waitlist-alerted:" + email, alerts + id])
    s.delete(key);
}
/** Saves a held signup like a new submission. Repeating it changes nothing. */
export function restore(s: KeyValues, held: Entry) {
  // An approved or declined request is no longer pending, so look at every entry of this address.
  const latest = Math.max(0, ...Array.from(s.list<Entry>({ prefix: "waitlist:" }), ([, entry]) => entry)
    .filter((entry) => entry.email === held.email).map((entry) => millis(entry.updated_at)));
  if (flag("signup.superseded", latest, millis(held.updated_at))) return;
  const previous = pending(s, held.email);
  const kept = previous && Object.fromEntries(Object.entries(previous).filter(([field]) =>
    flag("signup.keepsSaved", field, !held[field as keyof Entry])));
  save(s, { ...previous, ...held, ...kept });
}

export function signup(
  s: SyncKvStorage,
  url: URL,
  method: string,
  to: SignupRoute,
  b: Body,
  locale: Language,
  audit: (id: string, event: string) => void,
  atomic: <T>(fn: () => T) => T,
  ip: string,
): {
  data: { data: object };
  mail?: [string, string, string];
  inviteMail?: boolean;
} {
  if (to.operation === "signup") {
    check(method === "POST", "Not found", 404);
    throttle(s, atomic, to.action === "waitlist" ? "wait" : to.action, ip);
    if (to.action === "waitlist") throttle(s, atomic, "email", email(b.email));
  }
  return atomic(() => applySignup(s, url, to, b, locale, audit));
}

function applySignup(
  s: SyncKvStorage, url: URL, { operation, group, id, action }: SignupRoute, b: Body, locale: Language,
  audit: (id: string, event: string) => void,
) {
  const now = new Date().toISOString();
  const result = (data: object) => ({ data: { data } });
  const all = <T extends { created_at: string }>(prefix: string) =>
    Array.from(s.list<T>({ prefix, reverse: true }), ([, row]) => row)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  function find(code: string) {
    const id = s.get<string>("signup-code:" + code);
    return id ? s.get<SignupInvite>("invite:" + id) : undefined;
  }
  function recipient(value: unknown) {
    if (value === undefined || value === null || value === "") return undefined;
    return email(value);
  }
  function inviteMail(invite: SignupInvite, language: Language): [string, string, string] {
    const expiry = invite.expires_at
      ? formatDateTime(invite.expires_at, language, {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "UTC",
      })
      : "";
    const mail = JSON.parse(invoke("inviteMail", JSON.stringify({
      language, to: invite.email ?? "", code: invite.code, url: "https://blasto.dev", expiry,
    }))) as { ok: boolean; to: string; subject: string; text: string };
    check(mail.ok);
    return [mail.to, mail.subject, mail.text];
  }
  function create(options: Body, waitlist_id?: string) {
    const rawCode = options.code === undefined
      ? call("auth.code", "invite", ...random(8))
      : str(options.code, 1, 65536).toUpperCase();
    check(rawCode.length <= 64 && !rawCode.includes("\0"));
    const code = invoke("invite", rawCode);
    check(code);
    check(!find(code), "INVITE_EXISTS", 409);
    const address = recipient(options.email);
    const invite: SignupInvite = {
      id: crypto.randomUUID(), code, waitlist_id, created_at: now,
      max_uses: options.max_uses === undefined ? 1 : num(options.max_uses, 1),
      uses_count: 0, redemptions: [], expires_at: expiry(options),
      note: optional(options.note) ?? "",
      ...(address ? { email: address } : {}),
    };
    s.put("invite:" + invite.id, invite);
    s.put("signup-code:" + code, invite.id);
    audit(invite.id, "signupCreated");
    return invite;
  }
  function pageInvites() {
    const invites = all<SignupInvite>("invite:");
    const parsed = JSON.parse(invoke("page", JSON.stringify({
      page: url.searchParams.get("page") ?? "",
      page_size: url.searchParams.get("page_size") ?? "",
      limit: url.searchParams.get("limit") ?? "",
      total: String(invites.length),
    }))) as {
      ok: boolean; page: number; page_size: number; total: number;
      total_pages: number; has_prev: boolean; has_next: boolean; offset: number; end: number;
    };
    check(parsed.ok);
    const { page, page_size, total, total_pages, has_prev, has_next, offset, end } = parsed;
    return {
      invites: invites.slice(offset, end),
      pagination: { page, page_size, total, total_pages, has_prev, has_next },
    };
  }

  if (operation === "signup") {
    if (action === "waitlist") {
      const address = email(b.email);
      const previous = pending(s, address);
      const request: Entry = {
        ...previous,
        id: previous?.id ?? crypto.randomUUID(),
        name: str(b.name, 1, 200),
        email: address,
        company: optional(b.company) ?? previous?.company ?? "",
        use_case: optional(b.use_case) ?? previous?.use_case ?? "",
        language: normalizeLanguage(b.language) ?? previous?.language ?? locale,
        source: optional(b.source) ?? previous?.source ?? "",
        status: "pending",
        created_at: previous?.created_at ?? now,
        updated_at: now,
      };
      save(s, request);
      return result({ request: { id: request.id, status: request.status } });
    }
    const code = typeof b.code === "string" ? b.code.trim().toUpperCase() : "";
    rule("signup.code", b.code !== undefined && b.code !== null && b.code !== "",
      typeof b.code === "string", !code);
    // Storage refuses keys far longer than any code.
    const invite = code.length <= 384 ? find(code) : undefined;
    rule("signup.invite", !!invite, !!invite?.revoked_at, !!invite?.expires_at,
      millis(invite?.expires_at), Date.now(), invite?.uses_count ?? 0, invite?.max_uses ?? 0);
    check(invite, "INVITE_INVALID", 404);
    const redeem = action === "redeem";
    if (redeem) {
      invite.redemptions.push({
        redeemed_at: now,
        email: b.email === undefined ? undefined : email(b.email),
        username: optional(b.username),
        product: optional(b.product),
        tenant_id: optional(b.tenant_id),
      });
      invite.uses_count++;
      s.put("invite:" + invite.id, invite);
      audit(invite.id, "signupRedeemed");
    }
    const { id, max_uses, uses_count, expires_at } = invite;
    return result({
      ...(redeem ? { redeemed: true } : { valid: true }),
      invite: { id, code, max_uses, uses_count, expires_at, remaining_uses: max_uses - uses_count },
    });
  }

  if (group === "invites") {
    if (operation === "invites.list") return result(pageInvites());
    if (operation === "invites.create") {
      const invite = create(b, optional(b.waitlist_id));
      return {
        ...result({ invite, email_sent: false }),
        inviteMail: true,
        mail: invite.email ? inviteMail(invite, locale) : undefined,
      };
    }
    const invite = s.get<SignupInvite>("invite:" + id);
    check(invite, "INVITE_INVALID", 404);
    if (operation === "invites.revoke") invite.revoked_at ??= now;
    else if (operation === "invites.update") {
      if (b.max_uses !== undefined) invite.max_uses = num(b.max_uses, Math.max(1, invite.uses_count));
      invite.note = optional(b.note) ?? invite.note;
      invite.expires_at = expiry(b, invite.expires_at);
    } else throw new Failure("Not found", 404);
    s.put("invite:" + id, invite);
    audit(id, "signupChanged");
    return result({ invite });
  }
  if (operation === "waitlist.list") {
    const status = url.searchParams.get("status");
    return result({ requests: all<Entry>("waitlist:").filter((r) => !status || status === r.status) });
  }
  const key = "waitlist:" + id;
  const request = s.get<Entry>(key);
  check(request, "Not found", 404);
  const pendingKey = "pending-email:" + request.email;
  const pendingId = s.get<string>(pendingKey);
  let invite: SignupInvite | undefined;
  if (operation === "waitlist.delete") {
    if (pendingId === id) s.delete(pendingKey);
    s.delete(key);
    s.delete("waitlist-alerted:" + request.email);
    s.delete(alerts + id);
    audit(id, "waitChanged");
    return result({ deleted: true });
  }
  if (operation === "waitlist.approve") {
    invite = request.invite_id
      ? s.get<SignupInvite>("invite:" + request.invite_id)
      : create({
        max_uses: b.max_uses,
        expires_in_days: b.expires_in_days,
        email: request.email,
      }, id);
    check(invite, "INVITE_INVALID", 404);
    if (!invite.email) invite.email = request.email;
    request.status = "approved";
    request.invite_code = invite.code;
    request.invite_id = invite.id;
  } else if (operation === "waitlist.update") {
    if (b.status !== undefined) request.status = choice(b.status, states);
    rule("signup.pending", request.status, pendingId ?? "", id);
    if (b.note !== undefined) request.note = str(b.note);
  } else throw new Failure("Not found", 404);
  const index = call("signup.index", request.status, pendingId ?? "", id);
  if (index === "set") s.put(pendingKey, id);
  if (index === "clear") s.delete(pendingKey);
  request.updated_at = now;
  s.put(key, request);
  if (invite?.email) s.put("invite:" + invite.id, invite);
  audit(id, "waitChanged");
  if (operation === "waitlist.approve")
    return {
      ...result({ request, invite, email_sent: false }),
      inviteMail: true,
      mail: inviteMail(invite!, request.language),
    };
  return result({ request, invite });
}
