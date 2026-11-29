import Link from "next/link";
import type { MadeFrom as MadeFromRow } from "@/lib/render/provenance";

/**
 * Where a PDF came from (design §10): "Made from <page>, version <n>", the page a link while the viewer
 * can open it. A source removed since says so; one the viewer cannot open is not named.
 */
export function MadeFrom({ from }: { from: MadeFromRow }) {
  return (
    <span className="lib-made-from">
      Made from{" "}
      {from.pageId ? <Link href={`/p/${from.pageId}/history`}>{from.title}</Link> : from.state === "gone" ? <>{from.title} (since removed)</> : from.title}, version {from.version}
    </span>
  );
}
