import type { ProjectionWriter } from "./contract";

/**
 * On globalThis, like the write hooks: every server bundle's copy must see one registry. No imports: a
 * portal page reaches this through the contract module and must not pull the core in.
 */
const g = globalThis as unknown as { __sechuraProjectionWriters?: ProjectionWriter[] };
const writers: ProjectionWriter[] = (g.__sechuraProjectionWriters ??= []);

export function projectionWriters(): readonly ProjectionWriter[] {
  return writers;
}
