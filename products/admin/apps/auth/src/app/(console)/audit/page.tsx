import { ActivityLog, type ActivityLogActor, type ActivityLogEntry } from "@brand/react/ActivityLog";
import { Badge, Card } from "@/components/ui";
import { FilterMenu } from "@brand/react/Filter";
import { AdminPageHeader as PageHeader } from "@/components/workspace";
import { AppLabel, appDisplayName, appMessageForDisplay } from "@/components/app-mark";
import { LogPager } from "@/components/log-pager";
import { requireAdmin } from "@/lib/session";
import { db } from "@/db/client";
import { activityDetails, activityIdentityIds, activityLabel, activityRawDetails, activityTone, plainName } from "@/lib/activity-words";
import { identities } from "@/db/schema";
import { inArray } from "drizzle-orm";
import { consoleAppIds } from "@/lib/console-apps";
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

const ACTOR_WORDS: Record<string, string> & { system: string } = {
  system: "The product itself",
  key: "An API key",
  outsider: "Somebody outside the workspace",
  agent: "An agent",
  person: "Somebody in the product",
};

/**
 * Admin's rows are written in the same transaction as what they record. The LEFT join is on purpose:
 * `actor_identity_id` is `ON DELETE SET NULL`, so removing a person does not erase what they did. A product's
 * rows are copies: who, what, to what and when, never what a record said.
 */
export default async function AuditPage({ searchParams }: { searchParams: Promise<{ before?: string; after?: string; app?: string; person?: string }> }) {
  await requireAdmin();
  const params = await searchParams;
  const app = consoleAppIds().includes(params.app as AppId) ? (params.app as AppId) : undefined;
  const person = params.person && params.person.length <= 128 ? params.person : undefined;
  const [{ rows, newer, older, total }, everyone] = await Promise.all([pageActivityLog(db, pageAt(params), app, person), activityPeople(db)]);
  const who = person ? everyone.find((row) => row.id === person) : undefined;
  const whoName = who ? who.name ?? who.email : "this person";
  const people = await resolveCallers(db, rows.flatMap((row) => (row.app !== "management" && row.actorRef ? [{ app: row.app, identityRef: row.actorRef }] : [])));
  // An id with no row is somebody removed since.
  const ids = [...new Set(rows.flatMap((row) => (row.app === "management" ? activityIdentityIds(row.before, row.after) : [])))];
  const named = ids.length ? await db.select({ id: identities.id, name: identities.name, email: identities.email }).from(identities).where(inArray(identities.id, ids)) : [];
  const names = new Map(named.map((row) => [row.id, row.name ?? row.email]));

  return (
    <div className="admin-page">
      <PageHeader
        title="Activity"
        description="What happened in Admin and every product."
        actions={person ? <Link href={hrefWith("/assistants", { person })} className={buttonClass({ variant: "secondary" })}><Icon name="bot" />Their assistant calls</Link> : undefined}
      />

      {person && <p className="fx-hint">Their changes in Admin, and what they did in the products where they are linked.</p>}

      <Card>
        <ActivityLog
          embedded
          stack
          caption="Activity, newest first"
          switchKey="admin.audit.view"
          headings={{ who: "By" }}
          columns={[{ label: "Where", inTimeline: "line" }, { label: "Details", inTimeline: false }]}
          filters={
            <form method="get" className="contents">
              <FilterMenu
                size="sm"
                submitOnChange
                facets={[
                  { name: "person", label: "Person", anyLabel: "Everyone", options: everyone.map((row) => ({ value: row.id, label: row.name ?? row.email })) },
                  // A product this server does not have is never offered.
                  { name: "app", label: "Where", anyLabel: "Everywhere", options: (["management", ...installedProducts()] as AppId[]).map((id) => ({ value: id, label: appDisplayName(id) })) },
                ]}
                defaultValue={{ person: person ?? "", app: app ?? "" }}
              />
            </form>
          }
          empty={{ fox: "ear", children: person ? `Nothing by ${whoName}${app ? ` in ${appDisplayName(app)}` : ""} yet.` : app ? `Nothing has been read from ${appDisplayName(app)} yet.` : "Nothing has happened yet." }}
          entries={rows.map((row) => entry(row, names, row.actorRef ? people.get(`${row.app}:${row.actorRef}`) : undefined))}
        />
        <LogPager path="/audit" filters={{ app, person }} newer={newer} older={older} label={`${total.toLocaleString("en-GB")} entries, newest first`} />
      </Card>
    </div>
  );
}

function actor(row: ActivityLogRow, person?: { name: string | null; email: string }): ActivityLogActor {
  // No actor on Admin's own row means the system did it. Never put a name on an act nobody performed.
  if (row.app === "management") return row.actorEmail ? { name: row.actorName ?? row.actorEmail, detail: row.actorName ? row.actorEmail : undefined } : { name: "Foxden itself", kind: "machine" };
  if (person) return { name: person.name ?? person.email, detail: person.name ? person.email : undefined };
  const kind = row.actorKind ?? "system";
  return { name: ACTOR_WORDS[kind] ?? ACTOR_WORDS.system, kind: kind === "agent" ? "agent" : kind === "system" || kind === "key" || !ACTOR_WORDS[kind] ? "machine" : "person" };
}

function entry(row: ActivityLogRow, names: ReadonlyMap<string, string>, person?: { name: string | null; email: string }): ActivityLogEntry {
  const own = row.app === "management";
  const details = own ? appMessageForDisplay(activityDetails(row.before, row.after, { names }).join(" · ")) : "";
  const raw = own ? activityRawDetails(row.before, row.after) : [];
  const about = [row.subjectType ? plainName(row.subjectType) : null, row.subjectId].filter(Boolean).join(" ");
  return {
    id: row.id,
    at: row.at,
    who: actor(row, person),
    what: <span title={`${row.action}${about ? ` · ${about}` : ""}`}><Badge tone={activityTone(row.action)}>{activityLabel(row.action, row.app)}</Badge></span>,
    // `contain-inline-size` keeps the line's length out of the column's width: a line that does not wrap would
    // hold the table wider than its card.
    detail: details ? <span className="block max-w-[44rem] truncate contain-inline-size" title={details}>{details}</span> : undefined,
    details: raw.length > 0 ? <ul>{raw.map((line) => <li key={line}><code className="fx-code">{line}</code></li>)}</ul> : undefined,
    cells: [
      <AppLabel key="where" appId={row.app} className="whitespace-nowrap" />,
      raw.length > 0 ? <details key="raw" className="fx-hint"><summary>Details</summary><ul className="mt-1">{raw.map((line) => <li key={line}><code className="fx-code">{line}</code></li>)}</ul></details> : null,
    ],
  };
}
