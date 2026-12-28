// Private operator state. A job may be retried after losing the process between
// any two external writes. Keep the identity, grants and worker keys stable.
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, lstatSync, renameSync, unlinkSync, mkdirSync, realpathSync } from "node:fs";
import { join, isAbsolute } from "node:path";

export function workspaceId(value) {
  if (typeof value !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value)) throw Error("invalid workspace id");
  return value;
}

export class Journal {
  constructor(dir, id, keyHex, create) {
    this.id = workspaceId(id);
    if (!/^[a-f0-9]{64}$/i.test(keyHex ?? "")) throw Error("expected a 32-byte journal key in hexadecimal");
    this.key = Buffer.from(keyHex, "hex");
    if (!isAbsolute(dir)) throw Error("absolute state directory required");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const info = lstatSync(dir);
    if (!info.isDirectory() || info.uid !== process.getuid() || info.mode & 0o077 || realpathSync(dir) !== dir ||
        dir === process.cwd() || dir.startsWith(process.cwd() + "/"))
      throw Error("state directory must be private and outside the checkout");
    this.file = join(dir, id + ".gcm");
    this.lock = this.file + ".lock";
    writeFileSync(this.lock, String(process.pid), { mode: 0o600, flag: "wx" });
    try {
      if (existsSync(this.file)) {
        const stat = lstatSync(this.file);
        if (!stat.isFile() || stat.mode & 0o077 || stat.uid !== process.getuid()) throw Error("unsafe journal");
        const bytes = readFileSync(this.file);
        const decipher = createDecipheriv("aes-256-gcm", this.key, bytes.subarray(0, 12));
        decipher.setAAD(Buffer.from("blasto.cloud.v1/" + this.id));
        decipher.setAuthTag(bytes.subarray(12, 28));
        const data = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8"));
        this.state = data.state;
        this.secrets = data.secrets;
      } else {
        if (!create) throw Error("existing workspace requires its original journal");
        this.secrets = {};
        this.state = { marker: randomUUID(), drives: {}, claimed: {}, opened: {} };
        this.save();
      }
    } catch (error) { this.close(); throw error; }
  }

  save() {
    const iv = randomBytes(12);
    const enc = createCipheriv("aes-256-gcm", this.key, iv);
    enc.setAAD(Buffer.from("blasto.cloud.v1/" + this.id));
    const body = Buffer.concat([enc.update(JSON.stringify({ state: this.state, secrets: this.secrets })), enc.final()]);
    const temp = this.file + "." + randomUUID();
    writeFileSync(temp, Buffer.concat([iv, enc.getAuthTag(), body]), { mode: 0o600, flag: "wx", flush: true });
    renameSync(temp, this.file);
  }

  update(fields) { Object.assign(this.state, fields); this.save(); }
  secret(name, make = () => randomBytes(32).toString("hex")) {
    if (!Object.hasOwn(this.secrets, name)) { this.secrets[name] = make(); this.save(); }
    return this.secrets[name];
  }
  forget(name) { if (Object.hasOwn(this.secrets, name)) { delete this.secrets[name]; this.save(); } }
  close() { this.key.fill(0); unlinkSync(this.lock); }
}
