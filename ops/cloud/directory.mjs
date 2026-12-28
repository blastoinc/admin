// Trust the signed-in Admin service for plan selection, placements and stages.
// Check all identifiers before using them in paths, queries or provider calls.
import { request } from "node:https";
import { workspaceId } from "./state.mjs";

export const adminOrigin = "https://admin.blasto.dev";
export const segment = { core: "core", "command-center": "command", vibe: "vibe", bots: "bots", pulse: "pulse" };
export const clusterId = value => typeof value === "string" && /^[a-z0-9-]{1,32}$/.test(value);
export const cfid = value => typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
export const workerName = (job, app) => "bc-" + job.id.replaceAll("-", "") + "-" + app;
export const publicName = (job, app) => workerName(job, app === "core" ? "gateway" : app);

export function verifyJob(job, id) {
  const token = workspaceId(id).replaceAll("-", "");
  if (!job || job.id !== id || job.database !== "bc" + token.slice(0, 28) ||
      job.db_user !== job.database || job.bucket !== "blasto-cloud-" + token ||
      typeof job.slug !== "string" || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(job.slug) ||
      job.slug.startsWith("xn--") || job.host !== job.slug + ".core.blasto.dev" ||
      !clusterId(job.cluster) || !Number.isSafeInteger(job.revision) || job.revision < 1 ||
      !["queued", "database", "storage", "deployed", "active", "moving"].includes(job.stage) ||
      (job.stage === "moving" ? !clusterId(job.destination) || job.destination === job.cluster : job.destination !== ""))
    throw Error("invalid directory placement");
  const apps = job.price?.products;
  if (!Array.isArray(apps) || !apps.includes("core") || !apps.includes("command-center") ||
      new Set(apps).size !== apps.length || Object.keys(job.origins || {}).length !== apps.length ||
      apps.some(app => !Object.hasOwn(segment, app) || job.origins[app] !== "https://" + job.slug + "." + segment[app] + ".blasto.dev") ||
      typeof job.license_key !== "string" || !job.license_key || typeof job.email !== "string" || !job.email)
    throw Error("invalid directory grant");
  return job;
}

// No redirects or ambient browser headers. No bodies or response text in logs.
export function directory(secret, send = request) {
  if (!secret?.trim()) throw Error("missing operator credential");
  const post = (action, data) => new Promise((resolve, reject) => {
    const req = send(adminOrigin + "/api/v1/cloud/" + action, {
      method: "POST", headers: { "Content-Type": "application/json", "X-Blasto-Service-Secret": secret },
      signal: AbortSignal.timeout(30000),
    }, res => {
      let body = "";
      res.setEncoding("utf8");
      res.on("error", reject);
      res.on("data", chunk => { body += chunk; if (body.length > 65536) res.destroy(Error("unexpected response")); });
      res.on("end", () => {
        if (res.statusCode !== 200) return reject(Error("directory call failed"));
        try {
          const result = JSON.parse(body);
          if (result.ok !== true) throw Error();
          resolve(result);
        } catch { reject(Error("unexpected directory response")); }
      });
    });
    req.on("error", reject);
    req.end(JSON.stringify(data));
  });
  return {
    async seats(id, body) {
      const response = (await post("seats", { ...body, id: workspaceId(id) })).seats;
      if (response?.id !== id || !/^sub_[A-Za-z0-9]+$/.test(response.subscription))
        throw Error("invalid subscription linkage");
      return response;
    },
    async job(id) { return verifyJob((await post("job", { id: workspaceId(id) })).job, id); },
    async report(job, stage, detail = {}) {
      await post("report", { ...detail, id: job.id, revision: job.revision, stage });
      const next = await this.job(job.id);
      if (next.revision !== job.revision + 1 || next.stage !== stage || next.host !== job.host ||
          next.cluster !== (job.stage === "moving" && !detail.rollback ? job.destination : job.cluster) ||
          (stage === "moving" && next.destination !== detail.destination)) throw Error("directory changed during step");
      return next;
    },
  };
}
