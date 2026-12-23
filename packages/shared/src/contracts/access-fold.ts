/**
 * The last access feed fold, kept in the product's `access_fold` row across a restart. Without it a product that
 * restarted while Admin was down would let a removed person's open session in.
 * It is only ever a reason to refuse: the whole feed is read again after a restart, and somebody the row does not
 * name is let in.
 */
import type { AccessChangeEntry, AccessChangeState } from "./revocations.ts";

/** postgres.js, as far as this needs it. */
export interface AccessFoldClient {
  unsafe(query: string, params?: string[]): PromiseLike<readonly unknown[]>;
}

export interface AccessFoldMemory {
  load(origin: string): Promise<AccessChangeState | null>;
  save(origin: string, state: AccessChangeState): Promise<void>;
}

/** `client` is asked for on use, so a feed module never opens a database by being imported. */
export function rememberedFold(client: () => Promise<AccessFoldClient> | AccessFoldClient): AccessFoldMemory {
  return {
    async load(origin) {
      const [row] = (await (await client()).unsafe("SELECT cursor, entries::text AS entries FROM access_fold WHERE origin = $1", [origin])) as {
        cursor: string;
        entries: string;
      }[];
      return row ? { cursor: row.cursor, entries: JSON.parse(row.entries) as AccessChangeEntry[] } : null;
    },
    async save(origin, state) {
      await (await client()).unsafe(
        `INSERT INTO access_fold (origin, cursor, entries) VALUES ($1, $2, $3::text::jsonb)
         ON CONFLICT (origin) DO UPDATE SET cursor = EXCLUDED.cursor, entries = EXCLUDED.entries, updated_at = now()`,
        [origin, state.cursor, JSON.stringify(state.entries)],
      );
    },
  };
}
