import { Stalled, type Row, type Session } from "./mirror.ts";
import { recall } from "../rules.ts";

const schema = [
  "CREATE TABLE IF NOT EXISTS blasto_admin_records(kind TEXT NOT NULL,id TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(kind,id))",
  "CREATE TABLE IF NOT EXISTS blasto_admin_meta(id INTEGER PRIMARY KEY,revision TEXT NOT NULL)",
];
// D1 limits the size of one result, so load in ranges of about this many characters.
const page = 8_000_000;

export async function within<T>(step: "revision" | "load" | "write" | "answer", task: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Stalled("D1 stalled: " + step)),
      Number(recall("request.databaseDeadline", step)));
  });
  try {
    return await Promise.race([task, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

export async function d1(db: D1Database): Promise<Session> {
  const current = () =>
    within("revision", db.prepare("SELECT revision FROM blasto_admin_meta WHERE id=1").first<string>("revision"));
  return {
    async revision() {
      try {
        return await current();
      } catch (error) {
        if (!/no such table/i.test(String(error))) throw error;
        await within("write", db.batch(schema.map((sql) => db.prepare(sql))));
        return current();
      }
    },
    async load() {
      const { results: sizes } = await within("load", db.prepare(
        "SELECT rowid AS n,length(body) AS size FROM blasto_admin_records ORDER BY rowid",
      ).all<{ n: number; size: number }>());
      const rows: Row[] = [];
      for (let i = 0; i < sizes.length;) {
        const start = sizes[i].n;
        let end = start, total = 0;
        while (i < sizes.length && (!total || total + sizes[i].size <= page)) {
          total += sizes[i].size;
          end = sizes[i++].n;
        }
        const { results } = await within("load", db.prepare(
          "SELECT kind,id,body FROM blasto_admin_records WHERE rowid BETWEEN ? AND ?",
        ).bind(start, end).all<Row>());
        for (const row of results) rows.push(row);
      }
      return rows;
    },
    async push(expected, next, rows) {
      // A batch is one transaction. A stale revision becomes NULL or a duplicate key and aborts it.
      const claim = expected === null
        ? db.prepare("INSERT INTO blasto_admin_meta(id,revision) VALUES(1,?)").bind(next)
        : db.prepare("UPDATE blasto_admin_meta SET revision=CASE revision WHEN ? THEN ? END WHERE id=1")
          .bind(expected, next);
      try {
        await within("write", db.batch([claim, ...rows.map(({ kind, id, body }) => body === null
          ? db.prepare("DELETE FROM blasto_admin_records WHERE kind=? AND id=?").bind(kind, id)
          : db.prepare("INSERT OR REPLACE INTO blasto_admin_records(kind,id,body) VALUES(?,?,?)")
            .bind(kind, id, body))]));
        return true;
      } catch (error) {
        if (/constraint failed: blasto_admin_meta/i.test(String(error))) return false;
        throw error;
      }
    },
    async close() {},
  };
}
