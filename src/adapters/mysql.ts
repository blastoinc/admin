import { createConnection } from "./mysql-client.js";
import type { Row, Session } from "./mirror.ts";

const schema = [
  "CREATE TABLE IF NOT EXISTS blasto_admin_records(kind VARCHAR(32) CHARACTER SET ascii NOT NULL,id VARBINARY(2048) NOT NULL,body LONGTEXT CHARACTER SET utf8mb4 NOT NULL,PRIMARY KEY(kind,id)) ENGINE=InnoDB",
  "CREATE TABLE IF NOT EXISTS blasto_admin_meta(id TINYINT NOT NULL PRIMARY KEY,revision VARCHAR(100) CHARACTER SET ascii NOT NULL) ENGINE=InnoDB",
];
// Keep each statement well below common max_allowed_packet settings.
const page = 1_000_000;

// Hyperdrive has no protocol-level prepared statements. Hex literals keep values out of
// SQL parsing whatever the server's sql_mode is.
const hex = (value: string) =>
  "X'" + Array.from(new TextEncoder().encode(value), (byte) => byte.toString(16).padStart(2, "0")).join("") + "'";
const text = (value: string) => `CONVERT(${hex(value)} USING utf8mb4)`;

// Accepts a mysql:// URL for a direct connection, or a Hyperdrive binding.
export async function mysql(target: string | Hyperdrive): Promise<Session> {
  const client = await createConnection(typeof target === "string"
    ? { uri: target, disableEval: true }
    : {
        host: target.host, port: target.port, user: target.user,
        password: target.password, database: target.database,
        disableEval: true, // Workers forbid the eval that mysql2 otherwise uses to parse rows.
      });
  client.on("error", () => {}); // Pending and subsequent queries reject on disconnect.
  let failed = false;
  async function query<T>(sql: string) {
    try {
      const [result] = await client.query({ sql, timeout: 20000 });
      return result as T;
    } catch (error) {
      failed = true;
      throw error;
    }
  }
  // NOW() keeps Hyperdrive from serving these reads from its cache.
  const current = async () => (await query<{ revision: string }[]>(
    "SELECT revision FROM blasto_admin_meta WHERE id=1 AND NOW() IS NOT NULL",
  ))[0]?.revision ?? null;
  return {
    async revision() {
      try {
        return await current();
      } catch (error) {
        if ((error as { code?: string }).code !== "ER_NO_SUCH_TABLE") throw error;
        for (const sql of schema) await query(sql);
        return current();
      }
    },
    load: () => query<Row[]>(
      "SELECT kind,CONVERT(id USING utf8mb4) AS id,body FROM blasto_admin_records WHERE NOW() IS NOT NULL",
    ),
    async push(expected, next, rows) {
      await query("START TRANSACTION");
      let claimed = true;
      if (expected === null) {
        try {
          await query(`INSERT INTO blasto_admin_meta(id,revision) VALUES(1,${text(next)})`);
        } catch (error) {
          if ((error as { code?: string }).code !== "ER_DUP_ENTRY") throw error;
          claimed = false;
        }
      } else {
        const { affectedRows } = await query<{ affectedRows: number }>(
          `UPDATE blasto_admin_meta SET revision=${text(next)} WHERE id=1 AND revision=${text(expected)}`,
        );
        claimed = affectedRows === 1;
      }
      if (!claimed) {
        await query("ROLLBACK");
        return false;
      }
      let values: string[] = [], size = 0;
      const flush = async () => {
        if (values.length)
          await query("REPLACE INTO blasto_admin_records(kind,id,body) VALUES " + values.join(","));
        values = [];
        size = 0;
      };
      for (const { kind, id, body } of rows) {
        if (body === null) {
          await query(`DELETE FROM blasto_admin_records WHERE kind='${kind}' AND id=${hex(id)}`);
          continue;
        }
        const value = `('${kind}',${hex(id)},${text(body)})`;
        if (size + value.length > page) await flush();
        values.push(value);
        size += value.length;
      }
      await flush();
      await query("COMMIT");
      return true;
    },
    // Destroying the socket after an error also discards an open transaction.
    async close() {
      if (failed) client.destroy();
      else await client.end();
    },
  };
}
