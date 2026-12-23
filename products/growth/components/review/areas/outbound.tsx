import { ReadOnlyNote } from "@/packages/brand/react/Notice";
import { canManage } from "@/lib/auth/require";
import { checkSequence } from "@/lib/outbound/check";
import { sequenceWithVersions } from "@/lib/outbound/sequences";
import { RELEASE_WORDS } from "@/lib/outbound/words";
import { shownMailboxes, VersionShown } from "@/components/outbound/VersionShown";
import type { WaitingItem } from "@/lib/outward/types";
import { releaseWaitingSequenceAction, sendBackSequenceAction } from "@/app/(app)/outreach/actions";
import { ReviewBody } from "../ReviewBody";
import type { Call } from "../types";
import type { AreaReviews } from "./index";

/**
 * Release (against the version print this drawer drew) and Send back are for a person who can manage the
 * app, never an agent.
 */

const form = (act: (prev: never, form: FormData) => Promise<unknown>, fields: Record<string, string> = {}): Call => ({
  shape: "form",
  act: act as unknown as Extract<Call, { shape: "form" }>["act"],
  fields,
});

export const outboundReviews: AreaReviews = {
  async sequence(db, user, item: WaitingItem) {
    const s = await sequenceWithVersions(db, item.id);
    if (!s || s.draft?.state !== "waiting") return null;
    const v = s.draft;
    const kind = s.live ? "publish" : "start";
    const manage = user.kind !== "agent" && canManage(user);
    const check = await checkSequence(db, v.definition);
    const mailboxes = await shownMailboxes(db, v.definition);
    return {
      body: (
        <ReviewBody item={item} thing={<VersionShown definition={v.definition} mailboxes={mailboxes} settings={{ dailyNew: s.sequence.dailyNew, ruleEntries: s.sequence.ruleEntries }} />} />
      ),
      decision: manage
        ? {
            confirm: RELEASE_WORDS.says(kind),
            blocked: check.blocking[0]?.sentence ?? null,
            release: form(releaseWaitingSequenceAction.bind(null, item.id) as never, { fingerprint: v.fingerprint, dailyNew: String(s.sequence.dailyNew), ruleEntries: s.sequence.ruleEntries ? "1" : "0" }),
            done: { words: kind === "start" ? "Released. The sequence has started." : "Released. The change is live." },
            sendBack: form(sendBackSequenceAction.bind(null, item.id) as never),
            sendBackDone: "Sent back as a draft, with your note.",
            reason: true,
            reasonMax: 500,
          }
        : null,
      readOnly: manage ? null : <ReadOnlyNote title={RELEASE_WORDS.whoDecides}>They let it go, or send it back with a note. Nothing goes before then.</ReadOnlyNote>,
    };
  },
};
