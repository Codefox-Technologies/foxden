import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { textParam } from "@codefox/shared/list/params.ts";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { roomsEnabled } from "@/lib/rooms/enabled";
import { forWhomChoices } from "@/lib/rooms/for-whom";
import { openedDeal } from "@/lib/rooms/for-whom-deal";
import { NewRoomForm } from "@/components/rooms/NewRoomDialog";
import { ShareDocumentsPage } from "@/components/rooms/ShareDocuments";
import { email as mailConfig } from "@/lib/config/env";
import { spacesForRooms } from "@/lib/rooms/rooms";
import styles from "@/components/rooms/rooms.module.css";
import { EmptyState, PageHeader } from "@/packages/brand/react/feedback";
import { PageBand } from "@/components/shell/PageBand";
import { Crumbs } from "@/components/shell/Crumbs";

export const metadata: Metadata = { title: "New room" };

/**
 * New room as a page, for the doors that arrive with something already chosen: a Fennec deal
 * card (`?fennec_deal=<id>`, the deal picked), a space (`?space=<slug>`, already chosen) and a page's "Add to a room" (`&page=<id>`, which goes
 * in once the room is made). The Rooms list asks the same one thing, its name, in a dialog.
 */
export default async function NewRoomPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  if (!roomsEnabled()) notFound();
  const viewer = viewerOf(user);
  const q = await searchParams;
  const dealId = textParam(q.fennec_deal)?.slice(0, 200) ?? null;
  const deal = dealId ? await openedDeal(viewer.organisationId, dealId) : null;
  const data = await forWhomChoices(getDb(), viewer, { deal, fromSlug: textParam(q.space) });
  const fromSpace = textParam(q.space) ? (await spacesForRooms(getDb(), viewer)).find((s) => s.slug === textParam(q.space)) : undefined;
  const from = fromSpace ? { id: fromSpace.id, name: fromSpace.name } : null;
  return (
    <div className={styles.page}>
      <Crumbs items={[{ label: "Rooms", href: "/rooms" }, { label: "New room" }]} />
      <PageBand flush>
        <PageHeader title="New room" description={dealId ? "A room is a page you share with people outside your company. Name it, then add what it shows." : undefined} />
      </PageBand>
      {!dealId ? (
        // The short way: name, documents, who can open it, publish. A room for a deal keeps its own form.
        <ShareDocumentsPage start={{ from, pageId: textParam(q.page)?.slice(0, 40) ?? null, mail: mailConfig() !== null }} />
      ) : data.spaces.length ? (
        <NewRoomForm data={data} fennecDeal={dealId} pageId={textParam(q.page)?.slice(0, 40) ?? null} dealNote={deal?.unread ? `${deal.unread} The room is linked to the deal all the same, and reads it again from its settings.` : null} />
      ) : (
        <EmptyState moment="empty" title="No space to make a room in" hint="A room shows a space's pages, so you need to be able to edit pages in one first." />
      )}
    </div>
  );
}
