import { THead, TBody, Tr } from "@brand/react/Table";
import { EmptyState } from "@brand/react/feedback";
import { Chip } from "@brand/react/controls";
import { APP_IDS, type AppId } from "@codefox/shared/contracts/events.ts";
import { originFor } from "@codefox/shared/apps/registry.ts";
import { AppLabel } from "@/components/app-mark";
import { Card, TableWrap, Td, Th, When } from "@/components/ui";
import { db } from "@/db/client";
import { levelLabel, levelTone } from "@/lib/access-words";
import { grantsForIdentity } from "@/modules/grants/service";
import { ProfileFrame, requireProfile } from "../frame";

export const metadata = { title: "Your access" };
export const dynamic = "force-dynamic";

/**
 * What a person may use, and at which level, in their own words (`access-words.ts`: never a stored role). Read only:
 * access is given by an Owner on People, never taken here. Each product opens from its row: an invitation's sign-in
 * lands here, so a new person goes on to the products they were given.
 */
export default async function ProfileAccessPage({ searchParams }: { searchParams: Promise<{ from?: string }> }) {
  const params = await searchParams;
  const profile = await requireProfile("/profile/access", params.from);
  const grants = (await grantsForIdentity(db, profile.identityId)).filter((grant) => APP_IDS.includes(grant.app as AppId));

  return (
    <ProfileFrame profile={profile} tab="access" from={params.from} wide>
      <p className="text-sm text-muted-fg">The products you can use, and what you can do in each. An Owner of your company changes these.</p>
      <div className="mt-4">
        <Card title="Your products">
          {grants.length === 0 ? (
            <EmptyState bare>You have no products yet. Ask an Owner of your company for access.</EmptyState>
          ) : (
            <TableWrap stack="line">
              <caption className="sr-only">The products you can use and your level in each.</caption>
              <THead>
                <Tr>
                  <Th>Product</Th>
                  <Th>Your level</Th>
                  <Th className="text-right">Since</Th>
                </Tr>
              </THead>
              <TBody>
                {grants.map((grant) => (
                  <Tr key={grant.app}>
                    <Td><ProductLink app={grant.app} /></Td>
                    <Td><Chip tone={levelTone(grant.app, grant.role)}>{levelLabel(grant.app, grant.role)}</Chip></Td>
                    <Td className="text-right"><When value={grant.grantedAt} /></Td>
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

/** The product's name, a link to it where this server knows its address (Admin's console is this origin). */
function ProductLink({ app }: { app: AppId }) {
  const href = app === "management" ? "/" : originFor(app, process.env);
  return href ? <a href={href} className="hover:underline"><AppLabel appId={app} /></a> : <AppLabel appId={app} />;
}
