import { Fragment } from "react";
import Link from "next/link";
import type { MadeFromSource } from "@/lib/history/made-from";

/** Only the sources the viewer may be told of reach here; one in the trash or removed since says so. */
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
