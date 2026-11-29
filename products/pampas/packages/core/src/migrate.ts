export class UnsupportedSchemaVersion extends Error { constructor(v: unknown) { super(`unsupported schemaVersion ${String(v)}`); } }
/** Upgrades any historical definition to the current schemaVersion. v1 is the first; add a step per bump and a golden test per version. */
export function migrateDefinition(input: unknown): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  const o = { ...(input as Record<string, unknown>) };
  const v = o.schemaVersion ?? 1;
  if (v === 1) return { ...o, schemaVersion: 1 };
  throw new UnsupportedSchemaVersion(v);
}
