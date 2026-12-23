import { Icon } from "@/packages/brand/react/icons";
import { PreviewFrame } from "@/packages/brand/react/PreviewFrame";
import { ReviewBody } from "@/components/review/ReviewBody";
import type { ReviewView } from "@/components/review/load";
import type { Call } from "@/components/review/types";
import type { User } from "@/lib/auth/session";
import { getCampaign } from "@/lib/campaigns/campaigns";
import type { Db } from "@/lib/db/client";
import { ARCHIVE_LEAVES_OUT, ARCHIVE_TEXT_MAX, archivePreview, whyNotShown } from "@/lib/emails/archive";
import { RELEASE_SAYS } from "@/lib/outward/release-words";
import type { WaitingItem } from "@/lib/outward/types";
import { releaseEntryAction, sendBackEntryAction } from "./archive-actions";

/** Show it releases exactly the copy drawn (its fingerprint). */
export async function archiveReview(db: Db, _user: User, item: WaitingItem): Promise<ReviewView | null> {
  const c = await getCampaign(db, item.id);
  if (!c) return null;
  const preview = await archivePreview(db, c);
  if (!preview) return null;
  const blocked = await whyNotShown(db, c);
  const body = (
    <ReviewBody item={item} asks="asks to show it in the public archive" when="As soon as you show it" facts={<>
        <li>
          <Icon name="globe" size={14} />
          {preview.address}
        </li>
        <li>
          <Icon name="eye-off" size={14} />
          {ARCHIVE_LEAVES_OUT}
        </li></>} thing={<PreviewFrame html={preview.html} title={`${item.title}, as a visitor to the archive will see it`} scale={0.8} height={560} eager />} />
  );
  const release: Call = { shape: "bare", act: releaseEntryAction.bind(null, c.id, preview.fingerprint) };
  const sendBack: Call = { shape: "form", act: sendBackEntryAction.bind(null, c.id) as Extract<Call, { shape: "form" }>["act"], fields: {} };
  return {
    body,
    decision: item.decide
      ? {
          confirm: RELEASE_SAYS.archiveEntry(preview.address),
          blocked,
          release,
          done: { words: "It shows in the public archive now." },
          sendBack,
          sendBackDone: "Sent back. Nothing shows.",
          reason: true,
          reasonMax: ARCHIVE_TEXT_MAX,
        }
      : null,
    readOnly: null,
  };
}
