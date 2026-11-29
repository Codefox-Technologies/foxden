import Link from "next/link";
import { hrefWith } from "@codefox/shared/list/params.ts";
import type { PageOutcome } from "@/lib/ai-sessions/revert";
import type { SessionPageRow } from "@/lib/ai-sessions/read";
import { REVERT_WORDS } from "@/lib/ai-sessions/words";
import { ROOM_REVERT_WORDS, type RoomRevert } from "@/lib/rooms/prepared-revert";
import { StateChip } from "@/components/StateChip";
import styles from "./history.module.css";

// Each outcome's tone (den canon v9, §6): what a revert did or would do is done well, left for a person is to do.
const TONE = { reverted: "success", merged: "success", trashed: "success", unchanged: "quiet", conflict: "attention", clash: "attention", "read-only": "quiet", purged: "danger", "in-trash": "quiet", "no-earlier": "quiet" } as const;
const SHORT = { reverted: "Reverted", merged: "Merged", trashed: "To the trash", unchanged: "Nothing to undo", conflict: "Left for you", clash: "Try again", "read-only": "Read only", purged: "Purged", "in-trash": "In the trash", "no-earlier": "Nothing earlier" } as const;

const listed = (ns: number[]) => (ns.length === 1 ? `version ${ns[0]}` : `versions ${ns.slice(0, -1).join(", ")} and ${ns[ns.length - 1]}`);

/**
 * A session's pages on its own page (design §6.4): each page it wrote that the reader can read, the
 * versions it wrote there, and what a revert would do to it, or what the reader's revert did, with the
 * comparison a person needs where a page was left for them.
 */
export function SessionPages({ pages, would, did }: { pages: SessionPageRow[]; would: Map<string, PageOutcome>; did: Map<string, PageOutcome> }) {
  return (
    <ul className={styles.sessionPages}>
      {pages.map((page) => {
        const done = did.get(page.id);
        const o = done ?? would.get(page.id);
        const compare = o?.detail.compare;
        return (
          <li key={page.id} className={styles.sessionPage}>
            <div className={styles.sessionPageHead}>
              <Link className="lib-row-title" href={`/p/${page.id}`}>{page.title}</Link>
              {o && <StateChip state={TONE[o.outcome]}>{SHORT[o.outcome]}</StateChip>}
            </div>
            <p className={styles.sessionPageMeta}>
              {page.space.name} · wrote {listed(page.versions)}
            </p>
            {o && (
              <p className={styles.sessionPageWhat}>
                {o.detail.why === "pages-under" ? "The session made it, and pages someone else added are under it: it stays, for a person to decide." : done ? REVERT_WORDS[o.outcome].did : REVERT_WORDS[o.outcome].would}
                {done?.version ? ` It is now version ${done.version}.` : null}
              </p>
            )}
            <p className={styles.sessionPageLinks}>
              {done?.version ? (
                <Link href={hrefWith(`/p/${page.id}/history/compare`, { from: page.versions[page.versions.length - 1]!, to: done.version })} aria-label={`What the revert changed, of ${page.title}`}>
                  What the revert changed
                </Link>
              ) : null}
              {compare && <Link href={hrefWith(`/p/${page.id}/history/compare`, compare)} aria-label={`Compare version ${compare.from} with ${compare.to}, of ${page.title}`}>Compare version {compare.from} with {compare.to}</Link>}
              <Link href={`/p/${page.id}/history`} aria-label={`History, of ${page.title}`}>History</Link>
            </p>
          </li>
        );
      })}
    </ul>
  );
}

const ROOM_TONE = { reverted: "success", deleted: "success", published: "attention", "changed-since": "attention", "already-deleted": "quiet", "read-only": "quiet" } as const;
const ROOM_SHORT = { reverted: "Goes back", deleted: "Deleted", published: "Published", "changed-since": "Left for you", "already-deleted": "Deleted", "read-only": "Read only" } as const;

/** The rooms a session prepared, beside its pages: what a revert would do to each, or did. */
export function SessionRooms({ rooms, done }: { rooms: RoomRevert[]; done: boolean }) {
  return (
    <ul className={styles.sessionPages}>
      {rooms.map((room) => {
        const gone = room.outcome === "deleted" || room.outcome === "already-deleted";
        return (
          <li key={room.roomId} className={styles.sessionPage}>
            <div className={styles.sessionPageHead}>
              {gone ? <span className="lib-row-title">{room.name}</span> : <Link className="lib-row-title" href={`/rooms/${room.roomId}`}>{room.name}</Link>}
              <StateChip state={ROOM_TONE[room.outcome]}>{ROOM_SHORT[room.outcome]}</StateChip>
            </div>
            <p className={styles.sessionPageMeta}>Room</p>
            <p className={styles.sessionPageWhat}>{done ? ROOM_REVERT_WORDS[room.outcome].did : ROOM_REVERT_WORDS[room.outcome].would}</p>
          </li>
        );
      })}
    </ul>
  );
}
