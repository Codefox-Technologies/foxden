import Link from "next/link";
import { buttonClass } from "@brand/react/controls";
import { Icon } from "@brand/react/icons";
import { Alert } from "@brand/react/Notice";
import { ownersTakeProductsAction } from "@/app/(console)/actions";
import { ActionForm } from "@/components/action-form";
import { AddAgent } from "@/components/add-agent";
import { appDisplayName } from "@/components/app-mark";
import { PeopleTable } from "@/components/people-table";
import { SettingLink, WorkspaceHeader } from "@/components/workspace";
import { Chip } from "@brand/react/controls";
import { SettingsGroup } from "@brand/react/Frame";
import { db } from "@/db/client";
import { configuredApps } from "@/lib/configured-apps";
import { peopleShown } from "@/lib/console-apps";
import { requireAdmin } from "@/lib/session";
import { ownerIsBehind } from "@/modules/grants/owner-rule";
import { ownerProducts } from "@/modules/grants/service";
import { liveConnections, providerName } from "@/modules/directory/service";
import { listIdentities } from "@/modules/identities/service";
import { listPendingInvitations } from "@/modules/invitations/service";

export const metadata = { title: "People" };
export const dynamic = "force-dynamic";

/**
 * Everyone in the workspace and what each can do, on one page (product owner: people and product
 * access are one thing). The table reads across as a person and down as a product; a person's record, in the
 * drawer or at `/people/<id>`, is where their levels are changed. Under the table: the two ways people come to be
 * here (an invitation you send, the company directory); each opens its own page and leads back here.
 *
 * The page stays a server component: it reads, and hands the list to `PeopleTable`, which owns filtering,
 * selection and the drawer. Every change underneath is a server action.
 */
export default async function PeoplePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const admin = await requireAdmin();
  const [params, people, invited, directories] = await Promise.all([
    searchParams, listIdentities(db).then(peopleShown),
    listPendingInvitations(db), liveConnections(db, admin.orgId),
  ]);
  const canWrite = admin.role === "owner";

  // An agent's owner is an active person, taken from the rows this page loaded.
  const owners = people.filter((person) => person.kind === "person" && person.orgKind === "home" && person.status === "active");

  // Owners the rule has not reached (`modules/grants/owner-rule.ts`): from before it, or since a product was
  // connected. Read from the rows already loaded; applying it is the action's own read.
  const products = ownerProducts();
  const behind = owners.filter((person) => ownerIsBehind(person.apps, products).length > 0);
  const missing = products.filter((app) => behind.some((person) => ownerIsBehind(person.apps, [app]).length > 0));
  // The table's columns: Admin first, then each product this server has.
  const columns = configuredApps().sort((a, b) => Number(b === "management") - Number(a === "management"));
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
              <Link href="/invitations" className={buttonClass({ variant: "primary" })}>
                <Icon name="user-plus" />
                Invite someone
              </Link>
            </>
          )
        }
      />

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

      <PeopleTable availableApps={columns} people={people} initialQuery={typeof params.q === "string" ? params.q : ""} canWrite={canWrite} viewerId={admin.identityId} />

      <SettingsGroup title="Joining">
        <SettingLink
          href="/invitations"
          icon="user-plus"
          title="Invitations"
          description={invited.length > 0 ? `Waiting: ${list.format(invited.slice(0, 3).map((row) => row.name || row.email))}${invited.length > 3 ? ` and ${invited.length - 3} more` : ""}.` : "None waiting."}
          trailing={invited.length > 0 ? <Chip tone="info">{invited.length} waiting</Chip> : undefined}
        />
        <SettingLink
          href="/directory"
          icon="refresh"
          title="Company directory"
          description={directories.length > 0 ? `${list.format(directories.map((row) => providerName(row.provider)))} groups give people access.` : "Sync people from Microsoft 365 or Google Workspace."}
          trailing={<Chip tone={directories.length > 0 ? "success" : "neutral"}>{directories.length > 0 ? "Connected" : "Not connected"}</Chip>}
        />
      </SettingsGroup>
    </div>
  );
}
