import type { Objects } from "./object-storage.ts";
export function r2(bucket: R2Bucket): Objects {
  return {
    async get(key) {
      const object = await bucket.get(key);
      return object ? new Uint8Array(await object.arrayBuffer()) : null;
    },
    open: async key => (await bucket.get(key))?.body ?? null,
    async put(key, value) { await bucket.put(key, value); },
    delete: key => bucket.delete(key),
  };
}
