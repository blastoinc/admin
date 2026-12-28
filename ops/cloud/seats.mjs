// Operator tooling for a customer-approved change. Admin is the only price
// authority. The provider computes proration for a pinned instant. The only
// output of a preview is a reviewable quote without credentials or card data.
import { randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { verifyJob } from "./directory.mjs";

const seconds = () => Math.floor(Date.now() / 1000);
const requireMatch = condition => { if (!condition) throw Error("seat change needs review"); };

function quote(job, offer, active) {
  return { version: 1, workspace: job.host, id: job.id, revision: offer.revision, change: offer.change,
    product: offer.current.selection, interval: offer.current.interval, currency: "usd",
    from: offer.current.seats, to: offer.next.seats, active, current_cents: offer.current.total_cents,
    software_cents: offer.next.software_cents, base_cents: offer.next.hosting.base_cents,
    per_user_cents: offer.next.hosting.user_cents, total_cents: offer.next.total_cents,
    period_end: offer.period_end, proration_date: offer.proration_date,
    proration_cents: offer.proration_cents, due_cents: offer.due_cents };
}

export async function activeUsers(job, store, stack) {
  const owners = new stack.Owners({ store, fetch, sleep: ms => new Promise(resolve => setTimeout(resolve, ms)) });
  const { users } = await owners.askCore(job.origins, "/api/users");
  requireMatch(Array.isArray(users) && users.every(u => typeof u.id === "string" && typeof u.active === "boolean") &&
    users.some(u => u.id === "owner") && new Set(users.map(u => u.id)).size === users.length);
  return 1 + users.filter(u => u.id !== "owner" && u.active).length;
}

async function preview(ctx, seats, change, proration_date) {
  const { job, directory, payments, count } = ctx;
  verifyJob(job, job.id);
  const result = await directory.seats(job.id, { action: "preview", seats });
  requireMatch(job.stage === "active" && result.revision === job.revision && change &&
    result.next?.seats === seats && Number.isSafeInteger(proration_date) &&
    proration_date >= seconds() - 600 && proration_date <= seconds());
  const active = await count();
  requireMatch(active >= 1 && active <= seats);
  const costs = await payments.preview(result, proration_date);
  const offer = { ...result, ...costs, change, proration_date };
  return { offer, review: quote(job, offer, active) };
}

export async function estimate(ctx, seats) {
  return (await preview(ctx, seats, randomBytes(16).toString("hex"), seconds())).review;
}

export async function resize(ctx, approved) {
  const { job, directory, count, payments, ceiling } = ctx;
  verifyJob(job, job.id);
  requireMatch(approved?.id === job.id && job.stage === "active" && /^[0-9a-f]{32}$/.test(approved.change));
  const change = approved.change;
  const seats = action => directory.seats(job.id, action);
  const status = await seats({ action: "status" });
  requireMatch(status.revision === job.revision);
  const finish = async result => {
    requireMatch(result.settled?.change === change && !result.pending);
    await ceiling(result.current.seats);
    return { id: job.id, change, outcome: result.settled.outcome, seats: result.current.seats };
  };
  if (status.settled?.change === change) return finish(status);

  let offer;
  if (status.pending) {
    // A crash after provider acceptance is recovered by matching its exact
    // metadata and paid invoice. Never reprice or allocate a second change ID.
    const p = status.pending;
    offer = { ...status, ...p, next: p.price, revision: status.revision - 1 };
    requireMatch(p.change === change && p.period_end === status.period_end &&
      isDeepStrictEqual(quote(job, offer, approved.active), approved));
  } else {
    const check = await preview(ctx, approved.to, change, approved.proration_date);
    requireMatch(isDeepStrictEqual(check.review, approved));
    offer = check.offer;
    const hold = await seats({ action: "hold", change, seats: approved.to, revision: job.revision,
      subscription: offer.subscription, period_end: approved.period_end, proration_date: approved.proration_date,
      total_cents: approved.total_cents, proration_cents: approved.proration_cents, due_cents: approved.due_cents,
      customer_approved: true });
    requireMatch(hold.pending?.change === change && hold.pending.price.total_cents === approved.total_cents);
  }
  // An in-flight membership change must lose its revision check if the ceiling
  // moved. Recount under that ceiling before any provider write.
  await ceiling(Math.min(offer.current.seats, offer.next.seats));
  const active = await count();
  let result;
  if (!status.pending && active > offer.next.seats) {
    result = { action: "cancel", unchanged: true };
  } else {
    requireMatch(active >= 1 && active <= offer.next.seats);
    result = await payments.settle(offer);
  }
  const confirmed = await seats({ ...result, change, subscription: offer.subscription });
  return finish(confirmed);
}
