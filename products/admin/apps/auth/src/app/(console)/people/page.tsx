import Link from "next/link";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { Person } from "@brand/react/Avatar";
import { buttonClass } from "@brand/react/controls";
import { Alert } from "@brand/react/Notice";
import { TBody, THead, Tr } from "@brand/react/Table";
import { emailInvitationAgainAction, ownersTakeProductsAction, revokeInvitationAction } from "@/app/(console)/actions";
import { ActionForm } from "@/components/action-form";
import { AddAgent } from "@/components/add-agent";
import { appDisplayName } from "@/components/app-mark";
import { InviteSomeone } from "@/components/invite-someone";
import { PeopleDirectory } from "@/components/people-directory";
import { PeopleTable } from "@/components/people-table";
import { ConsoleRowActions } from "@/components/row-actions";
import { Badge, Card, TableWrap, Td, Th, When } from "@/components/ui";
import { RemovedEarlier } from "@/components/removed-earlier";
import { WorkspaceHeader } from "@/components/workspace";
import { emailSignInConfig, entraConfig, env, googleOidcConfig } from "@/config/env";
import { db } from "@/db/client";
import { earlierRemovals } from "@/modules/earlier-removals/service";
import { NO_ACCESS, levelLabel } from "@/lib/access-words";
import { configuredApps } from "@/lib/configured-apps";
import { peopleShown } from "@/lib/console-apps";
import { requireAdmin } from "@/lib/session";
import { productName } from "@/lib/workspace-products";
import { ownerIsBehind } from "@/modules/grants/owner-rule";
import { ownerProducts } from "@/modules/grants/service";
import { listIdentities } from "@/modules/identities/service";
import { listPendingInvitations } from "@/modules/invitations/service";
import { getOrg } from "@/modules/orgs/service";

export const metadata = { title: "People" };
export const dynamic = "force-dynamic";

export default async function PeoplePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const admin = await requireAdmin();
  const [params, people, invited] = await Promise.all([
    searchParams, listIdentities(db).then(peopleShown),
    listPendingInvitations(db),
  ]);
  const canWrite = admin.role === "owner";
  const canMail = emailSignInConfig() !== null;
  const canSignIn = [googleOidcConfig(), entraConfig(), canMail].some(Boolean);
  const home = canWrite ? await getOrg(db, env().HOME_ORG_ID).catch(() => null) : null;
  // Suspended or removed before products switched people off: listed for an Owner, never acted on unasked.
  const earlier = canWrite ? await earlierRemovals(db) : [];

  // An agent's owner is an active person.
  const owners = people.filter((person) => person.kind === "person" && person.orgKind === "home" && person.status === "active");

  const products = ownerProducts();
  const behind = owners.filter((person) => ownerIsBehind(person.apps, products).length > 0);
  const missing = products.filter((app) => behind.some((person) => ownerIsBehind(person.apps, [app]).length > 0));
  const columns = configuredApps().sort((a, b) => Number(b === "management") - Number(a === "management"));
  // Active people of the company, never an agent.
  const models = owners.map((person) => ({ id: person.id, name: person.name || person.email, apps: person.apps }));
  const list = new Intl.ListFormat("en-GB", { style: "long", type: "conjunction" });
  const behindNames = list.format(behind.map((person) => person.name || person.email));

  return (
    <div className="admin-page">
      <WorkspaceHeader
        title="People"
        description="Everyone here, and their level in each product."
        actions={
          canWrite && (
            <>
              {owners.length > 0 && <AddAgent owners={owners.map(({ id, name, email }) => ({ id, name, email }))} emailExample="fox@agents.example.com" />}
              <InviteSomeone orgId={admin.orgId} apps={columns} models={models} mail={canMail} domain={home?.domain?.toLowerCase() ?? null} open={params.invite !== undefined} />
            </>
          )
        }
      />

      {canWrite && !canSignIn && (
        <Alert tone="warning" title="Nobody you invite can sign in yet" action={<Link href="/server/connections" className={buttonClass({ variant: "primary", size: "sm" })}>Set up sign-in</Link>}>
          Connect Google or Microsoft, or set an email sender.
        </Alert>
      )}
      {earlier.length > 0 && <RemovedEarlier people={earlier} />}
      {canWrite && behind.length > 0 && (
        <Alert
          tone="info"
          title={behind.length === 1 ? "1 Owner does not manage every product yet" : `${behind.length} Owners do not manage every product yet`}
          action={
            <ActionForm
              action={ownersTakeProductsAction}
              submitLabel="Give Owners every product"
              inline
              confirm={`Give ${behindNames} the level Can manage in ${list.format(missing.map(appDisplayName))}?\n\nAn Owner can manage every product. Check that each of them should be an Owner first.`}
            />
          }
        >
          {behindNames}. Nothing changes until you give them every product.
        </Alert>
      )}

      <PeopleTable availableApps={columns} people={people} models={models} initialQuery={typeof params.q === "string" ? params.q : ""} canWrite={canWrite} />

      {invited.length > 0 && (
        <Card id="invited" title="Invited" count={invited.length} subtitle="Their link has not been used yet.">
          <TableWrap stack>
            <caption>People invited who have not joined yet</caption>
            <THead>
              <Tr>
                <Th>Person</Th>
                <Th>Access</Th>
                <Th className="fit">Link</Th>
                <Th className="fit text-right">Link expires</Th>
                {canWrite && <Th className="fit"><span className="sr-only">Actions</span></Th>}
              </Tr>
            </THead>
            <TBody>
              {invited.map((invitation) => (
                <Tr key={invitation.id}>
                  <Td className="sm:max-w-64 fx-cell-primary">
                    <Person name={invitation.name ?? invitation.email} detail={invitation.name ? invitation.email : undefined} />
                  </Td>
                  <Td>
                    {invitation.apps.length === 0 ? (
                      <span className="fx-hint">{NO_ACCESS}</span>
                    ) : (
                      <span className="flex flex-wrap gap-1.5">
                        {invitation.apps.map((entry) => (
                          <Badge key={`${entry.app}:${entry.role}`} tone="neutral">
                            {productName(entry.app as AppId)}: {levelLabel(entry.app, entry.role)}
                          </Badge>
                        ))}
                      </span>
                    )}
                  </Td>
                  <Td className="fit fx-col-optional">
                    {invitation.mailedAt ? <>Emailed <When value={invitation.mailedAt} /></> : <span className="fx-hint">Not emailed</span>}
                  </Td>
                  <Td className="fit text-right fx-col-optional">
                    <When value={invitation.expiresAt} />
                  </Td>
                  {canWrite && (
                    <Td className="fit text-right fx-cell-end">
                      <ConsoleRowActions
                        label={`Actions for ${invitation.email}`}
                        actions={[
                          {
                            label: "Email a new link",
                            hidden: !canMail,
                            action: emailInvitationAgainAction,
                            fields: { invitationId: invitation.id },
                            confirm: `Email ${invitation.email} a new link?\n\nIt replaces the link they have, which stops working.`,
                          },
                          {
                            label: "Withdraw",
                            tone: "danger",
                            action: revokeInvitationAction,
                            fields: { invitationId: invitation.id },
                            confirm: `Withdraw the invitation for ${invitation.email}?\n\nThe link stops working immediately.`,
                          },
                        ]}
                      />
                    </Td>
                  )}
                </Tr>
              ))}
            </TBody>
          </TableWrap>
        </Card>
      )}

      {canWrite && <PeopleDirectory orgId={admin.orgId} apps={columns} arrived={typeof params.directory === "string" ? params.directory : undefined} />}
    </div>
  );
}
