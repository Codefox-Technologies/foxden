import { SectionHead } from "@/packages/brand/react/Frame";
import type { CampaignRow } from "@/lib/campaigns/campaigns";
import type { DbOrTx } from "@/lib/db/client";
import { ARCHIVE_LEAVES_OUT, ARCHIVE_REFUSE, archiveAddressOf, archiveOf, archiveStanding } from "@/lib/emails/archive";
import { ARCHIVE_LIMITS } from "@/lib/emails/archive-render";
import { topicName } from "@/lib/emails/archive-words";
import { ArchiveChoiceSwitch } from "./ArchiveControls";
import { setCampaignArchiveAction } from "./archive-actions";

export async function ArchiveSendCard({ db, campaign }: { db: DbOrTx; campaign: CampaignRow }) {
  if (!campaign.topicId) return null;
  const [archive, standing, topic] = await Promise.all([archiveOf(db, campaign.topicId), archiveStanding(db, campaign), topicName(db, campaign.topicId)]);
  return (
    <section className="growth-emails-sec" aria-label="Public archive">
      <SectionHead title="Public archive" aside={archive?.isOn ? `Its emails are listed at ${archiveAddressOf(archive.slug)}.` : undefined} />
        {!archive?.isOn ? (
          <p className="growth-muted">{ARCHIVE_REFUSE.off(topic)}</p>
        ) : (
          <div className="growth-stack-tight">
            <ArchiveChoiceSwitch topic={topic} on={standing.willShow} disabled={false} choose={setCampaignArchiveAction.bind(null, campaign.id)} />
            <p className="growth-muted growth-sec-note">{ARCHIVE_LEAVES_OUT}</p>
            {campaign.audience === "segment" ? <p className="growth-muted growth-sec-note">{`A segment's email shows once it reached at least ${ARCHIVE_LIMITS.segmentFloor} people.`}</p> : null}
          </div>
        )}
    </section>
  );
}
