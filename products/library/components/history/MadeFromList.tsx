import { Fragment } from "react";
import Link from "next/link";
import type { MadeFromSource } from "@/lib/history/made-from";

/**
 * What a version was made from (0058; lib/history/made-from.ts), on its History row as a PDF's source is (§10):
 * "Made from <page>, version <n>; <page>, version <n>", each page a link to its history. Only the sources the
 * viewer may be told of reach here; one in the trash or removed since says so.
 */
export function MadeFromList({ sources }: { sources: MadeFromSource[] }) {
  return (
    <span className="lib-made-from">
      Made from{" "}
      {sources.map((s, i) => (
        <Fragment key={`${s.pageId ?? s.title}-${s.version}-${i}`}>
          {i > 0 && "; "}
          {s.pageId ? <Link href={`/p/${s.pageId}/history#version-${s.version}`}>{s.title}</Link> : s.title}, version {s.version}
          {s.state === "trashed" ? " (in the trash)" : s.state === "gone" ? " (since removed)" : ""}
        </Fragment>
      ))}
    </span>
  );
}
