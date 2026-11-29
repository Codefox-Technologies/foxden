import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { DayMonth } from "@/components/LocalTime";
import { deleteAfterWords } from "@/components/spaces/closing-words";
import { RestoreSpaceButton, SpaceClosingButton, StopShareButton } from "@/components/spaces/SpaceClosing";
import { SettingsCard } from "@/components/settings/SettingsCard";
import { closes, SpaceSettingsFrame } from "@/components/spaces/SpaceSettingsFrame";
import { getDb } from "@/lib/db/client";
import { TRASH_DAYS } from "@/lib/pages/queries";
import { openShares, spaceHoldings } from "@/lib/spaces/lifecycle";
import { Alert } from "@/packages/brand/react/Notice";
import { settingsSpace } from "../load";

export const metadata: Metadata = { title: "Archive or delete" };

/**
 * Where a space ends (0094, lib/spaces/lifecycle.ts): archive it, which keeps everything and can be undone at any
 * time, or delete it, which takes it from everyone and can be undone for `TRASH_DAYS` days. Its managers' alone, by the
 * right they hold, so an archived space's managers reach it too; anyone else gets the 404 a missing tab gets. Each
 * button opens a confirm that says what stays and what goes for this space.
 */
export default async function SpaceClosingPage({ params }: { params: Promise<{ slug: string }> }) {
  const { user, viewer, space } = await settingsSpace(params, "closing");
  if (!closes(space)) notFound();
  const holdings = await spaceHoldings(getDb(), viewer, space.id);
  const shared = space.archivedAt ? await openShares(getDb(), viewer, space.id) : [];
  const closing = { id: space.id, name: space.name, typePlural: space.type?.plural ?? null };
  const afterDelete = space.type ? `/spaces/${space.type.key}` : "/spaces";
  return (
    <SpaceSettingsFrame space={space} tab="closing" userId={user.id} description={`Put ${space.name} away when it is finished, or remove it. Both can be undone.`}>
      {holdings.cannotClose ? (
        <SettingsCard id="space-closing" title="Archive or delete">
          <Alert tone="info" live="off">{holdings.cannotClose}</Alert>
        </SettingsCard>
      ) : (
        <>
          <SettingsCard
            id="space-archive"
            title={space.archivedAt ? "Archived" : "Archive"}
            subtitle={space.archivedAt ? undefined : "For a space that is finished but worth keeping: a client who left, a project that shipped."}
          >
            <div className="lib-stack lib-setting-body">
              {space.archivedAt ? (
                <>
                  <p>
                    {space.name} was archived on <DayMonth at={space.archivedAt} />. It is read only and out of the sidebar, the lists, search and Ask. Restoring it puts it back exactly as it was.
                  </p>
                  <div><RestoreSpaceButton spaceId={space.id} name={space.name} primary /></div>
                  {/* What is still open to people outside it, each of which its managers can stop without restoring it. */}
                  {(holdings.rooms > 0 || shared.length > 0) && (
                    <>
                      <h3 className="lib-group-label">Still open</h3>
                      {holdings.rooms > 0 && (
                        <p>
                          Its {holdings.rooms === 1 ? "room stays" : `${holdings.rooms} rooms stay`} open as {holdings.rooms === 1 ? "it is" : "they are"}. Unpublish or delete one from{" "}
                          <Link className="fx-link" href={`/rooms?space=${space.slug}`}>Rooms</Link>.
                        </p>
                      )}
                      {shared.length > 0 && (
                        <ul className="lib-people">
                          {shared.map((s) => (
                            <li key={s.id} className="lib-person-row">
                              <span className="lib-person-who">
                                <Link className="fx-link" href={`/p/${s.pageId}`}>{s.page}</Link>
                                <span className="fx-hint">{s.reaches}</span>
                              </span>
                              <StopShareButton pageId={s.pageId} shareId={s.id} page={s.page} reaches={s.reaches} />
                            </li>
                          ))}
                        </ul>
                      )}
                    </>
                  )}
                </>
              ) : (
                <>
                  <ul className="lib-closing-lines">
                    <li>It leaves everyone&apos;s sidebar, the lists of spaces, search, the graph and Ask.</li>
                    <li>It becomes read only. Nothing in it is deleted, and anyone who can open it today still can, from <Link className="fx-link" href="/spaces?view=archived">Archived spaces</Link>.</li>
                    <li>Its rooms and the pages shared from it stay open as they are.</li>
                    <li>You, or anyone else managing it, can restore it at any time.</li>
                  </ul>
                  <div><SpaceClosingButton space={closing} mode="archive" trashDays={TRASH_DAYS} /></div>
                </>
              )}
            </div>
          </SettingsCard>
          <SettingsCard id="space-delete" title="Delete" subtitle="For a space that should not exist. It is gone for everyone at once, with its pages, files and rooms.">
            <div className="lib-stack lib-setting-body">
              <p className="fx-hint">{deleteAfterWords(TRASH_DAYS)}</p>
              {holdings.cannotDelete && (
                <Alert tone="warning" live="off" title="It cannot be deleted yet">
                  {holdings.cannotDelete}
                </Alert>
              )}
              <div><SpaceClosingButton space={closing} mode="delete" afterDelete={afterDelete} trashDays={TRASH_DAYS} /></div>
            </div>
          </SettingsCard>
        </>
      )}
    </SpaceSettingsFrame>
  );
}
