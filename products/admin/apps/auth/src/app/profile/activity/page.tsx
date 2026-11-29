import { THead, TBody, Tr } from "@brand/react/Table";
import { EmptyState } from "@brand/react/feedback";
import { APP_IDS, type AppId } from "@codefox/shared/contracts/events.ts";
import { AppLabel } from "@/components/app-mark";
import { Badge, Card, TableWrap, Td, Th, When } from "@/components/ui";
import { db } from "@/db/client";
import { activityLabel, activityTone } from "@/lib/activity-words";
import { personalActivity } from "@/modules/profile/service";
import { ProfileFrame, requireProfile } from "../frame";

export const metadata = { title: "Your activity" };
export const dynamic = "force-dynamic";

/**
 * What Admin's activity log holds about a person: what they did, and what was done to their account (access given or
 * changed, their name or photo, their assistant connections), newest first. What happened and who did it, never the
 * entry's body.
 */
export default async function ProfileActivityPage({ searchParams }: { searchParams: Promise<{ from?: string }> }) {
  const params = await searchParams;
  const profile = await requireProfile("/profile/activity", params.from);
  const rows = await personalActivity(db, profile.identityId, 50);

  return (
    <ProfileFrame profile={profile} tab="activity" from={params.from} wide>
      <p className="text-sm text-muted-fg">The latest changes to your account, and the changes you made, newest first.</p>
      <div className="mt-4">
        <Card title="Activity">
          {rows.length === 0 ? (
            <EmptyState bare>Nothing recorded yet.</EmptyState>
          ) : (
            <TableWrap stack="line">
              <caption className="sr-only">Your account&apos;s activity, newest first.</caption>
              <THead>
                <Tr>
                  <Th>What happened</Th>
                  <Th>Product</Th>
                  <Th>By</Th>
                  <Th className="text-right">When</Th>
                </Tr>
              </THead>
              <TBody>
                {rows.map((row) => (
                  <Tr key={row.id}>
                    {/* The span takes the phone line's room, so the badge keeps its own width. */}
                    <Td><span><Badge tone={activityTone(row.action)}>{activityLabel(row.action)}</Badge></span></Td>
                    <Td>{row.app && APP_IDS.includes(row.app as AppId) ? <AppLabel appId={row.app as AppId} /> : <span className="text-faint-fg">None</span>}</Td>
                    <Td className="text-sm">{row.bySelf ? "You" : (row.actorName ?? row.actorEmail ?? <span className="text-faint-fg">Foxden</span>)}</Td>
                    <Td className="text-right"><When value={row.createdAt} /></Td>
                  </Tr>
                ))}
              </TBody>
            </TableWrap>
          )}
        </Card>
      </div>
    </ProfileFrame>
  );
}
