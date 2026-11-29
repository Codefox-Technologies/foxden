import Link from "next/link";
import { formatRelativeTime } from "@codefox/shared/format";
import { Chip } from "@/packages/brand/react/controls";
import { pageGlyph } from "@/components/kinds";
import { ExactTitle } from "@/components/LocalTime";
import { PageGlyphIcon } from "@/components/spaces/PageGlyph";
import type { PageFacts } from "@/lib/pages/overview";
import type { ListedPage } from "@/lib/pages/queries";

/** Pages as rows: what each is, its title (the link), where it lives (marked when that space is archived), and when for the recently opened. */
export function PageRows({ pages, facts, when = false }: { pages: ListedPage[]; facts: Map<string, PageFacts>; when?: boolean }) {
  return (
    <ul className="lib-rows">
      {pages.map((p) => (
        <li key={p.id} className="lib-row-item">
          <PageGlyphIcon glyph={pageGlyph(facts.get(p.id) ?? { kind: "doc" })} />
          <Link href={`/p/${p.id}`} className="lib-row-title">{p.title}</Link>
          <span className="lib-row-meta">
            {p.spaceName}
            {p.archived && (
              <>
                {" "}
                <Chip tone="quiet" size="sm">Archived</Chip>
              </>
            )}
            {when && (
              <>
                {" · "}
                <ExactTitle at={p.at}>{formatRelativeTime(p.at)}</ExactTitle>
              </>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}
