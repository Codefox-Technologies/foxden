import type { Metadata } from "next";
import type { CSSProperties } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { enumParam, hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { compareVersions, type ComparedVersion } from "@/lib/history/compare";
import type { LineDiff } from "@/lib/mcp/diff";
import { CompareBody } from "@/components/history/CompareBody";
import { DiffLegend, RawDiff } from "@/components/history/Diff";
import { LocalTime } from "@/components/LocalTime";
import { PageHeader } from "@/packages/brand/react/feedback";
import { PageBand } from "@/components/shell/PageBand";
import { Crumbs, pageCrumbs } from "@/components/shell/Crumbs";
import { RestoreVersion } from "@/components/history/HistoryControls";
import { breadcrumbs, latestVersion } from "@/lib/pages/queries";
import { canEditPages } from "@/lib/spaces/access";

export const metadata: Metadata = { title: "Compare versions" };

type Props = { params: Promise<{ id: string }>; searchParams: Promise<{ from?: string; to?: string; view?: string }> };

const number = (raw: unknown) => {
  const text = textParam(raw);
  return text && /^\d{1,9}$/.test(text) ? Number(text) : null;
};

const label = (v: ComparedVersion) => `Version ${v.number}${v.name ? ` (${v.name})` : ""}`;

/**
 * Two versions of a page compared (§6.4): the later as it reads, with the words and blocks added and
 * removed marked, and the raw markdown diff one click away (`?view=raw`). Over 2 MB of text a side,
 * or changed in too many places to diff, it says so and offers both to download (§15.4). Missing, unreadable and a version that is not the
 * page's own are the same 404 (§7.5).
 */
export default async function ComparePage({ params, searchParams }: Props) {
  const user = await requirePageUser();
  const viewer = viewerOf(user);
  const id = (await params).id;
  const query = await searchParams;
  const [from, to] = [number(query.from), number(query.to)];
  if (from === null || to === null) notFound();
  const view = enumParam(query.view, ["raw"] as const, "reading" as const);
  const result = await compareVersions(getDb(), viewer, id, Math.min(from, to), Math.max(from, to));
  if (!result) notFound();
  const { page } = result;
  const here = `/p/${page.id}/history/compare`;
  const download = (n: number) => `/p/${page.id}/history/download?v=${n}`;
  // Compare, then restore, on the one screen: the side that is not the newest, to an editor of a doc.
  const latest = page.kind === "doc" && canEditPages(page.space) && !page.trashedAt ? ((await latestVersion(getDb(), page.id))?.number ?? null) : null;
  const restorable = latest === null ? [] : [result.from, result.to].filter((v) => v.number !== latest);
  return (
    <div className="lib-page lib-reading">
      <Crumbs items={pageCrumbs(page, await breadcrumbs(getDb(), page), [{ label: "History", href: `/p/${page.id}/history` }, { label: "Compare" }])} />
      <PageBand>
        <PageHeader
          title={`${label(result.from)} and ${label(result.to)}`}
          description={<>From <LocalTime at={result.from.createdAt} /> to <LocalTime at={result.to.createdAt} />.</>}
          // Compare, then restore (den canon v9, 4.4: the head's one primary, last on the right).
          actions={
            restorable.length > 0 && (
              <span className="lib-row">
                {restorable.map((v, i) => <RestoreVersion key={v.number} pageId={page.id} version={v.number} baseVersion={latest} label={`Restore version ${v.number}`} primary={i === restorable.length - 1} />)}
              </span>
            )
          }
        />
      </PageBand>
      {result.kind === "doc" && (
        <>
          <nav
            className="fx-seg fx-seg-sm lib-compare-views"
            aria-label="How to show the changes"
            style={{ "--fx-seg-count": 2, "--fx-seg-index": view === "raw" ? 1 : 0 } as CSSProperties}
          >
            <span className="fx-seg-thumb" aria-hidden="true" />
            <Link className="fx-seg-item" aria-current={view === "reading" ? "page" : undefined} href={hrefWith(here, { from: result.from.number, to: result.to.number })}>
              Reading view
            </Link>
            <Link className="fx-seg-item" aria-current={view === "raw" ? "page" : undefined} href={hrefWith(here, { from: result.from.number, to: result.to.number, view: "raw" })}>
              Markdown diff
            </Link>
          </nav>
          <section aria-label="Changes">
            {view === "raw" ? (
              <Raw lines={result.lines} />
            ) : (
              <>
                <DiffLegend />
                <CompareBody before={result.before} after={result.after} />
              </>
            )}
          </section>
        </>
      )}
      {result.kind === "source" && (
        // An artifact (§10): its HTML source, line by line.
        <section aria-label="Changes">
          <Raw lines={result.lines} />
        </section>
      )}
      {result.kind === "too-large" && (
        <section className="lib-section" aria-label="Changes">
          {page.kind === "artifact" ? (
            <p>These versions are too large to compare here: a comparison reads at most 2 MB of source a side, of versions that do not differ in too many places.</p>
          ) : (
            <>
              <p>These versions are too large to compare here: a comparison reads at most 2 MB of text a side, of versions that do not differ in too many places. Download both and compare them on your computer.</p>
              <p className="lib-row">
                <a className="fx-btn" href={download(result.from.number)} download>Download version {result.from.number}</a>
                <a className="fx-btn" href={download(result.to.number)} download>Download version {result.to.number}</a>
              </p>
            </>
          )}
        </section>
      )}
      {result.kind === "unavailable" && <p className="lib-section">{result.message}</p>}
    </div>
  );
}

function Raw({ lines }: { lines: LineDiff }) {
  return lines.diff ? <RawDiff diff={lines.diff} /> : <p>These two versions hold the same text.</p>;
}
