// Narrow boundary. mysql2's own types need Node globals that the Worker environment lacks.
export interface MySqlClient {
  query(options: { sql: string; timeout: number }): Promise<[unknown, unknown]>;
  on(event: "error", listener: () => void): void;
  end(): Promise<void>;
  destroy(): void;
}
export function createConnection(options: {
  uri?: string;
  host?: string;
  port?: number;
  user?: string;
  password?: string;
  database?: string;
  disableEval: boolean;
}): Promise<MySqlClient>;
