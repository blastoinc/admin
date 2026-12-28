import type { KeyValues } from "./adapters/storage.ts";
import type { Body } from "./input.ts";
import type { License } from "./licensing.ts";
import { call, check, flag, millis, read, rule } from "./rules.ts";

type Invoice = {
  id: string;
  invoice_number: string;
  tenant_id: string;
  license_id: string | null;
  stripe_invoice_id: string | null;
  status: string;
  net_terms: string;
  days_until_due: number;
  created_at: string;
  term_applied: boolean;
} & Body;

type Verdict = { error: string; status: number };
function accepted<T extends Verdict>(result: T) {
  check(result.error === "", result.error, result.status);
  return result;
}

function protocol(value: string) {
  try { return new URL(value).protocol; } catch { return ""; }
}
const iso = (ms: number) => new Date(ms).toISOString();
const view = (row: Invoice) => ({ ...row, actions: read<string[]>("invoice.actions", row.status) });

export function invoices(
  s: KeyValues, operation: string, id: string, body: Body, query: URLSearchParams,
  atomic: (fn: () => void) => void, audit: (id: string, event: string) => void,
) {
  const rows = Array.from(s.list<Invoice>({ prefix: "invoice:" }), x => x[1]);
  if (operation === "invoice.list") {
    const matches = rows.filter(row => flag("invoice.matches",
      query.get("tenant_id") ?? "", query.get("status") ?? "", query.get("stripe_invoice_id") ?? "",
      row.tenant_id, row.status, row.stripe_invoice_id ?? ""));
    return { data: { options: read("invoice.options"), invoices: matches.sort((a, b) => b.created_at.localeCompare(a.created_at)).map(view) } };
  }
  const now = Date.now(), timestamp = iso(now), generated = crypto.randomUUID();
  const lookup = call("invoice.lookupKey", operation);
  const reference = typeof body.stripe_invoice_id === "string" ? body.stripe_invoice_id.trim() : "";
  const old = rows.find(row => row[lookup] === (lookup === "id" ? id : reference));
  rule("invoice.lookup", !!old, operation);
  if (operation === "invoice.get") return { data: { invoice: view(old!) } };

  const changed = (key: string) => key in body && body[key] !== old?.[key];
  function field(name: string, previous = old?.[name]) {
    const value = body[name];
    const kind = value === null ? "null" : Number.isSafeInteger(value) ? "integer" : typeof value;
    const text = typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
    const time = Date.parse(text), day = Date.parse(text.slice(0, 10));
    const result = read<Verdict & { values: string[] }>("invoice.field",
      name, kind, text, String(previous ?? ""), operation, !!old, timestamp, generated,
      protocol(text), Number.isFinite(time),
      Number.isFinite(day) ? iso(day).slice(0, 10) : "", Number.isFinite(time) ? iso(time) : "",
      changed("issued_at"), changed("days_until_due"), changed("net_terms"));
    return accepted(result).values[0];
  }
  const status = field("status", ""), paid = field("paid_at");
  const decision = accepted(read<Verdict & { state: string; paid: string; ignore: boolean }>(
    "invoice.state", operation, old?.status ?? "", status, paid, timestamp));
  const tenant_id = field("tenant_id"), license_id = field("license_id") || null;
  const invoice_number = field("invoice_number"), stripe_invoice_id = field("stripe_invoice_id") || null;
  const license = license_id ? s.get<License>("license:" + license_id) : undefined;
  rule("invoice.link", !!s.get("tenant:" + tenant_id), license_id ?? "", license?.tenant_id ?? "", tenant_id,
    rows.some(row => row.id !== old?.id && row.invoice_number === invoice_number),
    rows.some(row => row.id !== old?.id && !!stripe_invoice_id && row.stripe_invoice_id === stripe_invoice_id));
  const issued_at = field("issued_at"), due = field("due_at");
  const terms = accepted(read<Verdict & { deadline: number; net_terms: string; days_until_due: number }>(
    "invoice.terms", field("net_terms", ""), field("days_until_due", ""), old?.net_terms ?? "",
    millis(issued_at), millis(due), !!due));
  const activation_mode = field("activation_mode");
  const grant = read<{ applied: boolean; status?: License["status"]; expires?: number }>("invoice.grant",
    decision.state, activation_mode, !!old?.term_applied, license?.status ?? "", millis(license?.expires_at), now,
    rows.some(row => row.license_id === license_id && flag("invoice.covered", row.status, row.license_id ?? "", license_id ?? "", row.id, old?.id ?? "")),
    old?.status ?? "", !!s.get("cloud:" + tenant_id));
  const row: Invoice = {
    id: old?.id ?? generated, invoice_number, tenant_id, license_id, stripe_invoice_id,
    payment_method: field("payment_method"), contract_term: field("contract_term"), activation_mode,
    net_terms: terms.net_terms, days_until_due: terms.days_until_due,
    po_number: field("po_number") || null, stripe_subscription_id: field("stripe_subscription_id") || null,
    hosted_invoice_url: field("hosted_invoice_url") || null,
    amount_cents: Number(field("amount_cents")), currency: field("currency"),
    issued_at, due_at: iso(terms.deadline), paid_at: decision.paid || null, status: decision.state,
    payment_reference: field("payment_reference") || null, notes: field("notes") || null,
    created_at: old?.created_at ?? timestamp, updated_at: timestamp,
    term_applied: grant.applied,
  };
  atomic(() => {
    if (!decision.ignore) {
      s.put("invoice:" + row.id, row);
      if (license && grant.status) {
        license.status = grant.status;
        if (grant.expires !== undefined) license.expires_at = iso(grant.expires);
        s.put("license:" + license.id, license);
      }
    }
    audit(row.id, operation);
  });
  return { data: { invoice: view(decision.ignore ? old! : row) } };
}
