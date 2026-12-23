import Link from "next/link";
import type { RenditionRef } from "@/lib/pages/renditions";

/** Only renditions the reader can open reach it. */
export function RenditionLinks({ renditions }: { renditions: RenditionRef[] }) {
  return (
    <>
      {renditions.map((r, i) => (
        <span key={r.id}>
          {i > 0 && ", "}
          <Link className="lib-touch-link" href={`/p/${r.id}`} title={r.title}>
            {r.format ?? r.title}
          </Link>
        </span>
      ))}
    </>
  );
}
