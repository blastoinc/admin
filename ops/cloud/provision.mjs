// One invocation processes one Admin job. Admin is the source of truth for
// placement, stage CAS, license validity and activation. A local encrypted
// checkpoint covers actions which cannot share a transaction with Admin.
import { clusterId, verifyJob } from "./directory.mjs";
import { maintenance } from "./deployment.mjs";

export function preview(job, to, rollback) {
  verifyJob(job, job.id);
  if (to && (!clusterId(to) || to === job.cluster || !["active", "moving"].includes(job.stage) ||
      (job.destination && to !== job.destination))) throw Error("invalid move target");
  if (rollback && (to || job.stage !== "moving")) throw Error("invalid rollback");
  return { id: job.id, host: job.host, apps: job.price.products, stage: job.stage, revision: job.revision,
    cluster: job.cluster, destination: to || job.destination || undefined, rollback: !!rollback, bucket: job.bucket };
}

export async function provision({ id, directory, store, provider, database, plan, upload, check, status }, to, rollback = false) {
  let job = verifyJob(await directory.job(id), id);
  preview(job, to, rollback);
  const step = name => status?.(name);
  async function report(stage, fields) {
    step("directory-" + stage);
    job = verifyJob(await directory.report(job, stage, fields), id);
  }
  const password = key => store.secret("mysql-" + key);
  const drive = async key => {
    if (!store.state.databases?.includes(key)) throw Error("missing database checkpoint");
    return provider.ensureDrive(job, key, password(key));
  };
  async function prepare(key, db) {
    if (!store.state.databases?.includes(key)) {
      await db.setup(password(key));
      store.update({ databases: [...store.state.databases || [], key] });
    }
  }
  const publish = async workers => {
    for (const worker of workers) {
      step("deploy-" + worker.app);
      await provider.own(worker.worker.name);
      await upload(worker);
      await provider.own(worker.worker.name, true);
    }
  };
  const finish = async fresh => {
    step("publish");
    await provider.routes(job, "serve");
    step("verify");
    await check(job, fresh);
    await report("active", { verified: true, ...(fresh ? {} : { destination: job.destination, rollback }) });
    store.forget("bootstrap");
    store.update({ move: null });
  };

  step("preflight");
  await provider.preflight(job);
  await provider.checkCluster(job.cluster);
  if (job.stage === "active") {
    store.forget("bootstrap");
    if (store.state.move) store.update({ move: null });
    if (!to) {
      await provider.bucket(job);
      await drive(job.cluster);
      await check(job, false);
      return preview(job);
    }
    await provider.checkCluster(to);
    if (store.state.databases?.includes(to)) throw Error("target requires a clean placement");
    await report("moving", { destination: to });
  }

  if (job.stage !== "moving") {
    const key = job.cluster;
    if (job.stage === "queued") {
      step("database");
      await prepare(key, await database(key));
      await report("database");
    }
    step("private-storage");
    const binding = await drive(key);
    await provider.bucket(job);
    if (job.stage === "database") await report("storage");
    if (job.stage === "storage") {
      const workers = await plan(job, key, binding);
      await publish(workers);
      const db = await database(key);
      await db.serving(true);
      await report("deployed");
    }
    if (job.stage === "deployed") await finish(true);
    return preview(job);
  }

  const from = job.cluster, dest = job.destination;
  // The source remains assigned in Admin until the new database is verified.
  // Keep a failed or superseded placement locked for manual retention review.
  const move = store.state.move || { from, dest, revision: job.revision };
  if (move.from !== from || move.dest !== dest || move.revision !== job.revision ||
      (move.committed && rollback) || (move.rollback && !rollback)) throw Error("unsafe change of direction");
  const checkpoint = fields => store.update({ move: Object.assign(move, fields) });
  checkpoint({ rollback });
  await provider.bucket(job);
  const source = await database(from);
  const first = await source.open();
  if (!Number(first.serving) && !move.fencing) throw Error("unexpected source state");
  if (rollback) {
    // Re-enable only the original source. Never rewrite it with a partial copy.
    const original = await plan(job, from, await drive(from));
    if (move.fencing) {
      await publish(original);
      await source.serving(true);
    }
    await finish(false);
    return preview(job);
  }

  step("prepare-destination");
  await provider.checkCluster(dest);
  const target = await database(dest);
  await prepare(dest, target);
  const replacement = await plan(job, dest, await drive(dest));
  if (!move.committed) {
    if (Number((await target.open()).serving)) throw Error("destination already in service");
    step("maintenance");
    await publish([maintenance(job, replacement)]);
    await provider.routes(job, "maintenance");
    checkpoint({ fencing: true });
    step("drain");
    await source.serving(false);
    await target.serving(false);
    if (!move.verified) {
      step("verify-copy");
      const proof = await source.copyTo(target);
      checkpoint({ verified: proof });
    }
    await publish(replacement);
    // After this point a process failure must resume forward. The destination
    // may already have received a write, even if the routes have not changed.
    checkpoint({ committed: true });
  }
  if (Number((await source.open()).serving)) throw Error("source still serving");
  await target.serving(true);
  await finish(false);
  return preview(job);
}
