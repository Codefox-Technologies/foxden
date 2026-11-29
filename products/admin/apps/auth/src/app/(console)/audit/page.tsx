import { THead, TBody, Tr } from "@brand/react/Table";
import { Badge, Card, Disclosure, TableWrap, Td, Th, When } from "@/components/ui";
import { EmptyState } from "@brand/react/feedback";
import { FilterMenu } from "@brand/react/Filter";
import { AdminPageHeader as PageHeader } from "@/components/workspace";
import { Person } from "@brand/react/Avatar";
import { AppLabel, appDisplayName, appMessageForDisplay } from "@/components/app-mark";
import { LogPager } from "@/components/log-pager";
import { requireAdmin } from "@/lib/session";
import { db } from "@/db/client";
import { activityDetails, activityIdentityIds, activityLabel, activityRawDetails, activityTone, plainName } from "@/lib/activity-words";
import { identities } from "@/db/schema";
import { inArray } from "drizzle-orm";
import { CONSOLE_APP_IDS } from "@/lib/console-apps";
import { installedProducts } from "@/lib/configured-apps";
import { pageAt } from "@/lib/keyset";
import { resolveCallers } from "@/modules/mcp-events/service";
import { activityPeople, pageActivityLog, type ActivityLogRow } from "@/modules/product-activity/service";
import { hrefWith } from "@codefox/shared/list/params.ts";
import { buttonClass } from "@brand/react/controls";
import { Icon } from "@brand/react/icons";
import Link from "next/link";
import type { AppId } from "@codefox/shared/contracts/events.ts";

export const metadata = { title: "Activity" };
export const dynamic = "force-dynamic";

/** Who acted, when it was not a person Admin can name. */
const ACTOR_WORDS: Record<string, string> = {
  system: "The product itself",
  key: "An API key",
  outsider: "Somebody outside the workspace",
  agent: "An agent",
  person: "Somebody in the product",
};

/**
 * What happened across the suite, newest first, twenty to a page: every change made in Admin, and every entry of
 * each product's own log (product owner: one place to look, and where an anomaly detector will read).
 * A filter, then the log; what an entry holds is said once, folded under it.
 *
 * Admin's own rows are written in the same transaction as the thing they record, so a row cannot describe something
 * that did not happen. Their actors are joined with a LEFT join on purpose: `actor_identity_id` is
 * `ON DELETE SET NULL` so removing a person does not erase what they did. A product's rows are copies Admin read
 * from that product (`modules/product-activity`): who, what, to what and when, never what a record said. The
 * product's own page still holds the detail.
 */
export default async function AuditPage({ searchParams }: { searchParams: Promise<{ before?: string; after?: string; app?: string; person?: string }> }) {
  await requireAdmin();
  const params = await searchParams;
  const app = CONSOLE_APP_IDS.includes(params.app as AppId) ? (params.app as AppId) : undefined;
  const person = params.person && params.person.length <= 128 ? params.person : undefined;
  const [{ rows, newer, older, total }, everyone] = await Promise.all([pageActivityLog(db, pageAt(params), app, person), activityPeople(db)]);
  const who = person ? everyone.find((row) => row.id === person) : undefined;
  const whoName = who ? who.name ?? who.email : "this person";
  // A product names its actor by its own user id; Admin knows who that is when the person is linked.
  const people = await resolveCallers(db, rows.flatMap((row) => (row.app !== "management" && row.actorRef ? [{ app: row.app, identityRef: row.actorRef }] : [])));
  // The people Admin's own rows point at by id, named in one read; an id with no row is somebody removed since.
  const ids = [...new Set(rows.flatMap((row) => (row.app === "management" ? activityIdentityIds(row.before, row.after) : [])))];
  const named = ids.length ? await db.select({ id: identities.id, name: identities.name, email: identities.email }).from(identities).where(inArray(identities.id, ids)) : [];
  const names = new Map(named.map((row) => [row.id, row.name ?? row.email]));

  return (
    <div className="admin-page">
      <PageHeader
        title="Activity"
        description="What happened in Admin and every product."
        actions={person ? <Link href={hrefWith("/mcp/activity", { person })} className={buttonClass({ variant: "secondary" })}><Icon name="bot" />Their assistant calls</Link> : undefined}
      />

      {/* A GET form, as on Assistant calls: choosing a person or an app starts again from the newest page. */}
      <form method="get" className="console-toolbar">
        <FilterMenu
          size="sm"
          submitOnChange
          facets={[
            { name: "person", label: "Person", anyLabel: "Everyone", options: everyone.map((row) => ({ value: row.id, label: row.name ?? row.email })) },
            // Admin and the products installed beside it: a product this server does not have is never offered.
            { name: "app", label: "Where", anyLabel: "Everywhere", options: (["management", ...installedProducts()] as AppId[]).map((id) => ({ value: id, label: appDisplayName(id) })) },
          ]}
          defaultValue={{ person: person ?? "", app: app ?? "" }}
        />
      </form>
      {person && <p className="fx-hint">Their changes in Admin, and what they did in the products where they are linked.</p>}

      <Card>
        {rows.length === 0 ? (
          <EmptyState fox="ear" bare>{person ? `Nothing by ${whoName}${app ? ` in ${appDisplayName(app)}` : ""} yet.` : app ? `Nothing has been read from ${appDisplayName(app)} yet.` : "Nothing has happened yet."}</EmptyState>
        ) : (
          <TableWrap stack>
            <caption>Activity, newest first</caption>
            <THead>
              <Tr>
                <Th>What happened</Th>
                <Th className="fit">Where</Th>
                <Th>By</Th>
                <Th className="fit text-right">When</Th>
              </Tr>
            </THead>
            <TBody>
              {rows.map((row) => <Row key={row.id} row={row} names={names} person={row.actorRef ? people.get(`${row.app}:${row.actorRef}`) : undefined} />)}
            </TBody>
          </TableWrap>
        )}
        <LogPager path="/audit" filters={{ app, person }} newer={newer} older={older} label={`${total.toLocaleString("en-GB")} entries, newest first`} />
      </Card>

      <Disclosure summary="What an entry holds">
        <p className="fx-hint">An entry says who did what, to what, and when. What a record said stays in the product.</p>
      </Disclosure>
    </div>
  );
}

function Row({ row, person, names }: { row: ActivityLogRow; person?: { name: string | null; email: string }; names: ReadonlyMap<string, string> }) {
  const own = row.app === "management";
  const details = own ? activityDetails(row.before, row.after, { names }) : [];
  const raw = own ? activityRawDetails(row.before, row.after) : [];
  const about = [row.subjectType ? plainName(row.subjectType) : null, row.subjectId].filter(Boolean).join(" ");
  return (
    <Tr>
      {/* The words lead; the stored key and what it was about stay one hover away, for whoever is tracing an act. */}
      <Td className="fx-cell-primary w-full" title={`${row.action}${about ? ` · ${about}` : ""}`}>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={activityTone(row.action)}>{activityLabel(row.action, row.app)}</Badge>
        </div>
        {/* One line, cut with an ellipsis: a long detail must not make its row taller than the rows around it. The
            whole of it is in the hover. Its own length is kept out of the column's width (`contain-inline-size`): a
            line that does not wrap would otherwise hold the table wider than its card. The cell asks for the slack. */}
        {details.length > 0 && <p className="fx-hint mt-1 max-w-[44rem] truncate contain-inline-size" title={appMessageForDisplay(details.join("  ·  "))}>{appMessageForDisplay(details.join("  ·  "))}</p>}
        {/* The stored ids, for whoever is tracing an act: never on the line, one click away. */}
        {raw.length > 0 && <details className="fx-hint mt-1"><summary>Details</summary><ul className="mt-1">{raw.map((line) => <li key={line}><code className="fx-code">{line}</code></li>)}</ul></details>}
      </Td>
      <Td className="fit"><AppLabel appId={row.app} className="whitespace-nowrap" /></Td>
      <Td className="max-w-64 text-fg">
        {own && row.actorEmail ? (
          <Person name={row.actorName ?? row.actorEmail} detail={row.actorName ? row.actorEmail : undefined} />
        ) : own ? (
          // No actor means the system did it: a self-provisioned identity, an invitation accepted by its holder,
          // the first-run bootstrap. Inventing an administrator here would put a name on an act nobody performed.
          <span className="fx-hint">Foxden itself</span>
        ) : person ? (
          <Person name={person.name ?? person.email} detail={person.name ? person.email : undefined} />
        ) : (
          <span className="fx-hint" title={row.actorRef ?? undefined}>{ACTOR_WORDS[row.actorKind ?? "system"] ?? ACTOR_WORDS.system}</span>
        )}
      </Td>
      <Td className="fit text-right fx-cell-end">
        <When value={row.at} />
      </Td>
    </Tr>
  );
}
