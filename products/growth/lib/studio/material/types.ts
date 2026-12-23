import type { SuiteMaterial } from "@codefox/shared/contracts/suite-graph.ts";

/** As one person may see it now. Nothing of it is stored in Growth but, on a draft, its id, title, time and address. */
export type Material = SuiteMaterial;

export type MaterialKind = SuiteMaterial["kind"] | "mention";

/** A mention has no speakers and no summary, and its words are from outside the company. */
export interface ReadMaterial extends Omit<Material, "kind"> {
  id: string;
  kind: MaterialKind;
  /** For the screen that shows what was picked: never sent, never stored. */
  heard?: { source: string; author: string | null; names?: string[] };
  /** A mention a person marked "quote it, with a link". */
  quote?: { url: string; who: string; source: string } | null;
}
