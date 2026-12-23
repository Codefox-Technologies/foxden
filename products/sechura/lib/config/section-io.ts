import type { ConfigOp } from "@/lib/changesets/ops";
import type { Id } from "@/lib/core/types";
import type { Tx } from "@/lib/db/tx";
import type { Unit } from "./diff";
import type { EntityRefKind, RefMapper } from "./entity-refs";
import type { EntityRef } from "./flat";

/**
 * How a section the core doesn't know reads, diffs and changes: a lane registers it in
 * lib/config/sections.ts and touches nothing else of lib/config.
 * read: by key, leaving out what names a board the reader can't see
 * entities: a kind, a path unique in the file, the keys an operation names it by, and its properties
 * plan: the operations for one unit of change with their phase, or why none can make it
 * mapRefs: rewrites the workspace-level keys it names (a template install namespaces them)
 * keyKind: its entries' own keys are workspace-level keys of this kind
 * People in values are `$person` / `$agent` / `$team` markers.
 */

export interface SectionReadContext {
  hiddenBoards: ReadonlySet<Id>;
  /** Types kept only on boards the reader can't see, and fields a field rule hides from them. */
  hiddenTypes?: ReadonlySet<Id>;
  hiddenFields?: ReadonlySet<Id>;
  includeArchived: boolean;
  refs(value: unknown, where: string): unknown;
}

export interface SectionEntity { kind: string; path: string; ref: EntityRef; props: Record<string, unknown> }

export interface SectionIO<T> {
  kinds: readonly string[];
  read(tx: Tx, ws: Id, ctx: SectionReadContext): Promise<T | undefined>;
  entities(value: T): SectionEntity[];
  plan(unit: Unit): Array<{ op: ConfigOp; phase: number }> | string;
  mapRefs?(value: T, f: RefMapper): T;
  keyKind?: EntityRefKind;
}
