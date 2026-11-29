import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { and, eq, isNull } from "drizzle-orm";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { assembleBriefing } from "@/lib/brain/brief/assemble";
import { briefingKey } from "@/lib/brain/brief/render";
import { nextMeeting } from "@/lib/brain/brief/upcoming";
import { brainMayAct } from "@/lib/brain/identity";
import { whyOff } from "@/lib/brain/settings";
import { getDb } from "@/lib/db/client";
import { pages } from "@/lib/db/schema";
import { organisationDefaults } from "@/lib/notifications/defaults";
import { canEditPages, getSpace } from "@/lib/spaces/access";
import { forOneParty } from "@/lib/spaces/types";
import { BriefingLive } from "@/components/brain/BriefingLive";
import { BriefMeButton } from "@/components/brain/BriefMe";
import { Crumbs } from "@/components/shell/Crumbs";
import { PageBand } from "@/components/shell/PageBand";
import { CardBody } from "@/packages/brand/react/Card";
import { Card } from "@/packages/brand/react/controls";
import { PageHeader } from "@/packages/brand/react/feedback";
import { Alert } from "@/packages/brand/react/Notice";

export const metadata: Metadata = { title: "Briefing" };

/**
 * A client space's live briefing (B4): the briefing's facts read now, as the viewer may see them, for
 * the next meeting Fennec knows within a week. The briefing page in the space is every reader's and holds the calls
 * and what changed; what was sent, read and asked is here, for the people who may see the rooms. Anyone who reads
 * the space may open it (it shows them only what they may see); "Brief me" is its editors'.
 */
export default async function SpaceBriefing({ params }: { params: Promise<{ slug: string }> }) {
  const user = await requirePageUser();
  const viewer = viewerOf(user);
  const db = getDb();
  const space = await getSpace(db, viewer, { slug: (await params).slug });
  if (!space || !forOneParty(space)) notFound();
  const meeting = await nextMeeting(db, viewer.organisationId, space.fennecCompanyId);
  const facts = await assembleBriefing(db, viewer, space.id, { meeting });
  if (!facts) notFound();
  const { timeZone } = await organisationDefaults(db, viewer.organisationId);
  const [page] = await db
    .select({ id: pages.id, title: pages.title })
    .from(pages)
    .where(and(eq(pages.spaceId, space.id), eq(pages.key, briefingKey(meeting?.id ?? null)), isNull(pages.trashedAt)));
  const editor = canEditPages(space);
  const asks = editor && !(await whyOff(db, viewer.organisationId, "brief", space.id)) && (await brainMayAct(db, viewer.organisationId));
  const seesRooms = editor || facts.sent.length > 0 || facts.read.length > 0 || facts.questions.length > 0;
  const crumbs = [...(space.type ? [{ label: space.type.plural, href: `/spaces/${space.type.key}` }] : []), { label: space.name, href: `/s/${space.slug}` }, { label: "Briefing" }];
  return (
    <div className="lib-page lib-reading">
      <Crumbs items={crumbs} />
      <PageBand>
        <PageHeader
          title={`Briefing for ${space.name}`}
          description={meeting ? `For ${meeting.title || "the next meeting"}, as you may see it now.` : "As you may see it now. No meeting is coming up in the next week."}
          actions={asks ? <BriefMeButton spaceId={space.id} slug={space.slug} /> : undefined}
        />
      </PageBand>
      {page && (
        <Alert tone="info" size="sm" live="off">
          Everyone who reads this space reads the briefing page, <Link className="fx-link" href={`/p/${page.id}`}>{page.title}</Link>. This screen adds what only the people who may see its rooms are shown.
        </Alert>
      )}
      <section className="lib-section lib-measure" aria-label="The briefing">
        <Card>
          <CardBody>
            <BriefingLive facts={facts} timeZone={timeZone} seesRooms={seesRooms} />
          </CardBody>
        </Card>
      </section>
    </div>
  );
}
