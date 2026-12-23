import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { after } from "next/server";
import { requirePageActor } from "@/lib/auth/page";
import { isDomainError } from "@/lib/core/errors";
import { withReadSnapshot } from "@/lib/db/tx";
import { loadAccessScope, readableBoardByKey } from "@/lib/access/boards";
import { loadBoardPage } from "@/lib/ui/board-data";
import { markBoardSeen } from "@/lib/ui/card-extras";
import { loadRecordCard, type RecordCardData } from "@/lib/ui/record-card";
import { readProject } from "@/lib/core/projects/projects";
import type { Params } from "@/lib/ui/view-state";
import { EmptyState } from "@/packages/brand/react/feedback";
import { BoardClient } from "@/components/views/BoardClient";
import { VIEWPORT_COOKIE, viewportHint } from "@/lib/ui/viewport";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ board: string }>; searchParams: Promise<Params> };

/** The board's key stands in only when the person cannot read its name. */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { board } = await params;
  const actor = await requirePageActor(`/b/${board}`);
  const name = await withReadSnapshot(async (tx) => {
    const scope = await loadAccessScope(tx, actor);
    return [...scope.boards.values()].find((b) => b.key === board && scope.grants.has(b.id))?.name;
  });
  return { title: name ?? board };
}

export default async function BoardPage({ params, searchParams }: Props) {
  const { board } = await params;
  const sp = await searchParams;
  const actor = await requirePageActor(`/b/${board}`);
  const recordParam = typeof sp.record === "string" ? sp.record : null;
  try {
    const { data, project, card } = await withReadSnapshot(async (tx) => {
      const data = await loadBoardPage(tx, actor, board, sp);
      const project = await readProject(tx, actor, data.board);
      let card: RecordCardData | null = null;
      if (recordParam) card = await loadRecordCard(tx, actor, recordParam).catch(() => null);
      return { data, project, card };
    });
    after(() => markBoardSeen(actor, data.board.id));
    // The window's width as the request knows it, so a phone's first paint of the table has its phone widths.
    const viewport = viewportHint((await cookies()).get(VIEWPORT_COOKIE)?.value, (await headers()).get("user-agent"));
    return <BoardClient data={data} project={project} initialRecord={recordParam} initialCard={card} initialPanel={sp.panel === "columns" ? "columns" : null} viewport={viewport} />;
  } catch (e) {
    if (!isDomainError(e) || e.code !== "not_found") throw e;
    // An old link to an archived board says so, to somebody who can read it.
    const archived = await withReadSnapshot(async (tx) => readableBoardByKey(await loadAccessScope(tx, actor), board));
    if (!archived?.archivedAt) notFound();
    return (
      <div className="wl-page sx-route-state">
        <EmptyState bare moment="notFound" title={`${archived.name} is archived`} hint="Its records are kept. Restoring it in Settings, Workspace brings it back as it was."
          action={<Link className="fx-btn" href="/settings/workspace#ws-archived">See archived boards</Link>} />
      </div>
    );
  }
}
