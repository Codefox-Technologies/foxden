import { CopyButton } from "@/packages/brand/react/copy";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import type { User } from "@/lib/auth/session";
import type { CampaignRow } from "@/lib/campaigns/campaigns";
import type { DbOrTx } from "@/lib/db/client";
import { ARCHIVE_LEAVES_OUT, ARCHIVE_TEXT_MAX, archivePreview, archiveStanding } from "@/lib/emails/archive";
import { bareAddress } from "@/lib/emails/archive-render";
import { waitingWords } from "@/lib/outward/words";
import { ArchiveEntryControls, ArchiveWaiting } from "./ArchiveControls";
import { releaseEntryAction, sendBackEntryAction, setCampaignArchiveAction } from "./archive-actions";

/** Null when there is no ask waiting. `#archive` is where an archive ask leads. */
export async function ArchiveAsk({ db, campaign: c, user }: { db: DbOrTx; campaign: CampaignRow; user: User }) {
  if (c.state !== "sent") return null;
  const standing = await archiveStanding(db, c);
  if (standing.state !== "waiting") return null;
  const preview = await archivePreview(db, c);
  if (!preview) return null;
  const person = user.kind === "person";
  return (
    <ArchiveWaiting
      name={c.name}
      ask={{ askedBy: standing.askedBy ? { name: standing.askedBy.name, agent: standing.askedBy.agent } : null, askedAt: (standing.askedAt ?? c.updatedAt).toISOString(), note: standing.note }}
      copy={{ html: preview.html, address: preview.address }}
      leavesOut={ARCHIVE_LEAVES_OUT}
      release={person ? releaseEntryAction.bind(null, c.id, preview.fingerprint) : null}
      sendBack={person ? sendBackEntryAction.bind(null, c.id) : null}
      reasonMax={ARCHIVE_TEXT_MAX}
    />
  );
}

/** Anchored `#archive` unless an ask's card holds the anchor. */
export async function ArchiveFact({ db, campaign: c, user }: { db: DbOrTx; campaign: CampaignRow; user: User }) {
  const standing = await archiveStanding(db, c);
  if (c.state !== "sent") {
    return <span id="archive">{standing.why ?? (standing.willShow ? "Shows in its topic's public archive once it has gone" : "Not shown once it has gone")}</span>;
  }
  const state = (standing.state === "none" || standing.state === "hidden") && standing.why ? "cannot" : standing.state;
  const preview = state === "cannot" ? null : await archivePreview(db, c);
  const words =
    state === "shown"
      ? null
      : state === "waiting"
        ? `${waitingWords(user.kind !== "agent")} (asked by ${standing.askedBy?.name ?? "an agent"})`
        : state === "cannot"
          ? standing.why
          : standing.hiddenWhy === "words"
            ? "Taken out: it held a customer's withdrawn words"
            : standing.hiddenWhy === "sent_back" && standing.sentBackReason
              ? `Not shown: sent back (${standing.sentBackReason})`
              : standing.takenOutAt
                ? // Shown once, then taken out: never read as an email that never showed.
                  (
                    <>
                      Taken out of the archive <LocalTime at={standing.takenOutAt.toISOString()} format="relative" />
                    </>
                  )
                : "Not shown";
  return (
    <span id={state === "waiting" ? undefined : "archive"} className="growth-stack-tight">
      {state === "shown" && standing.address ? (
        <span className="growth-archive-address">
          <span className="growth-archive-url">{`Shown at ${bareAddress(standing.address)}`}</span>
          <CopyButton value={standing.address} label="Copy" />
        </span>
      ) : (
        <span>{words}</span>
      )}
      {state === "cannot" ? null : (
        <ArchiveEntryControls
          name={c.name}
          state={state}
          copy={preview ? { html: preview.html, address: preview.address } : null}
          leavesOut={ARCHIVE_LEAVES_OUT}
          show={setCampaignArchiveAction.bind(null, c.id, true)}
          hide={setCampaignArchiveAction.bind(null, c.id, false)}
          askHref="#archive"
        />
      )}
    </span>
  );
}
