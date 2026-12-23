import { NETWORKS } from "./networks";
import type { PostView } from "./posts";

type Line = Pick<PostView["targets"][number], "state" | "network" | "figures">;

/** Null while none has been read. */
export function leadFigure(t: Line): string | null {
  if (t.state !== "published" || !t.figures) return null;
  const network = NETWORKS[t.network];
  const lead = network.limits.figures.find((f) => t.figures![f] !== undefined);
  if (!lead) return null;
  const n = t.figures[lead]!;
  const word = (network.figureWords[lead]?.label ?? lead).toLowerCase();
  return `${n} ${n === 1 ? word.replace(/s$/, "") : word}`;
}

