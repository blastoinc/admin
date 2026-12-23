// Worker entry for BLASTO_DATABASE=hyperdrive. It keeps mysql2 and nodejs_compat out of other deployments.
import worker, { AdminDO as Base, type Env } from "./index.ts";
import { mysql } from "./adapters/mysql.ts";

export class AdminDO extends Base {
  constructor(state: DurableObjectState, env: Env) {
    super(state, env, mysql);
  }
}
export default worker;
