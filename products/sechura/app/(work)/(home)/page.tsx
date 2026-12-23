import { PendingButton } from "@/components/ui/PendingButton";
import { PageHead } from "@/components/shell/PageHead";
import Link from "next/link";
import { AlarmClock, CalendarClock, Eye, EyeOff, Layers } from "lucide-react";
import { requirePageActor } from "@/lib/auth/page";
import { workspaceName } from "@/lib/in-admin";
import { withReadSnapshot } from "@/lib/db/tx";
import { formatRelativeTime } from "@codefox/shared/format/index.ts";
import { Alert } from "@/packages/brand/react/Notice";
import { PrefLink } from "@/components/shell/PrefLink";
import { enumParam, hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { workPage } from "@/lib/ui/work-page";
import type { ApprovalListItem } from "@/lib/core/approvals/read";
import { EmptyState } from "@/packages/brand/react/feedback";
import { loadHome } from "@/lib/ui/home";
import { daySummary, greeting, longDate, slaWords } from "@/lib/ui/home-view";
import { readPreferences } from "@/lib/core/preferences/store";
import { WorkGroups } from "@/components/home/WorkGroups";
import { stageOptions } from "@/lib/ui/stage-options";
import { myWork, type MyWorkGrouping } from "@/lib/core/mywork/my-work";
import { ICON, ICON_SM } from "@/components/ui/icons";
import { cookies } from "next/headers";
import { sql } from "drizzle-orm";
import { one } from "@/lib/db/tx";
import { capabilitiesOf } from "@/lib/access/capabilities";
import { workspaceAiAvailability } from "@/lib/ai/availability";
import { showsWelcome, WELCOME_COOKIE } from "@/lib/ui/welcome";
import { bundledTemplates, featuredTemplates, roleLabel, stageColours } from "@/templates/catalog";
import type { BoardColour } from "@/lib/ui/board-look";
import { FirstRun } from "@/components/home/FirstRun";
import { todaySourceFromEnv } from "@codefox/shared/contracts/today.ts";
import { TodayPanel } from "@/packages/brand/react/TodayPanel";
import { showWelcomeAction } from "../home-actions";
import { ServerForm } from "@/components/ui/ServerForm";

export const dynamic = "force-dynamic";

const SUMMARY_HREF = { due: "#work", overdue: "#work", approvals: "#approvals", sla: "#sla" } as const;

export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePageActor("/");
  const now = new Date();
  // Admin asks the other apps as this person; Work's own items are in My work.
  const source = todaySourceFromEnv(process.env, "sechura");
  const day = source && (
    <section className="sx-home-day" aria-labelledby="today">
      <h2 id="today" className="sx-home-panel-title">Today in your other apps</h2>
      <TodayPanel source={source} empty="No meetings today, and nothing is due in your other apps." />
    </section>
  );
  const sp = await searchParams;
  const [h, options, groupBy, includeDone] = await withReadSnapshot(async (tx) => {
    const prefs = await readPreferences(tx, actor, ["my_work"]);
    // With nothing in the address, the grouping and "show done" this person last chose.
    const saved = prefs.my_work as { group?: MyWorkGrouping; done?: boolean } | undefined;
    const fromUrl = sp.by !== undefined || sp.done !== undefined;
    const by: MyWorkGrouping = enumParam(fromUrl ? sp.by : saved?.group, ["due", "stage"] as const, "due");
    const done = fromUrl ? textParam(sp.done) === "1" : saved?.done === true;
    const home = await loadHome(tx, actor, { now, groupBy: by, includeDone: done });
    return [home,
      await stageOptions(tx, actor, [...new Set(home.work.items.map((i) => i.typeId))]), by, done] as const;
  });
  // The first response carries only visible rows. Recheck access for later pages and searches.
  async function loadWork(query: string, key?: string, offset = 0) {
    "use server";
    const viewer = await requirePageActor("/");
    const fresh = await withReadSnapshot((tx) => myWork(tx, viewer, { groupBy, includeDone }));
    return workPage(fresh.groups, query, key, offset);
  }

  // Someone on no board can still be named on a record, or asked to decide one: that is their day, not the guide.
  if (!h.boards.length && !h.work.items.length && !h.approvals.waiting.length && !h.approvals.asked.length && !h.changes.length && !h.sla.total) {
    const caps = capabilitiesOf(actor);
    const admin = caps.has("config.approve") && actor.channel === "ui";
    if (showsWelcome({ boards: h.boards.length, dismissedBy: (await cookies()).get(WELCOME_COOKIE)?.value, principalId: actor.principal.id })) {
      const [workspace, ai] = await Promise.all([
        withReadSnapshot(async (tx) => (await one<{ name: string }>(tx, sql`SELECT name FROM workspace WHERE id = ${actor.principal.workspaceId}`))?.name).then((name) => name ? workspaceName(name) : "your workspace"),
        workspaceAiAvailability(actor),
      ]);
      return <FirstRun firstName={h.firstName} workspace={workspace} guest={actor.principal.kind === "guest"} admin={admin}
        canPropose={actor.channel === "ui" && caps.has("config.propose")} assistant={ai.assistant.available}
        templates={admin ? featuredTemplates().map((t) => ({
          key: t.key, name: t.name, description: t.summary, boards: t.counts.boards, automations: t.counts.automations, roles: t.teams.map(roleLabel),
          colour: t.look.colour, icon: t.look.icon, art: stageColours(t) as BoardColour[],
        })) : []} templateCount={bundledTemplates().length} day={day} />;
    }
    return (
      <div className="wl-page">
        <PageHead overview title="Welcome" />
        {day}
        <EmptyState title="No boards yet" hint={actor.principal.kind === "guest" ? "Boards you're added to show up here." : "Boards you're a member of, or that are shared with your organisation, show up here."}
          action={actor.principal.role === "admin" ? <Link className="fx-btn fx-btn-primary" href="/boards/new">Create a board</Link>
            : actor.channel === "ui" && caps.has("config.propose") ? <Link className="fx-btn fx-btn-primary" href="/projects/new">Start a project</Link> : undefined}>
          {actor.principal.role === "admin" ? null : <p>Ask a manager to add you to a board.</p>}
          <ServerForm action={showWelcomeAction}><PendingButton className="fx-btn fx-btn-ghost fx-btn-sm">Show the getting-started guide</PendingButton></ServerForm>
        </EmptyState>
      </div>
    );
  }

  const { work, sla, approvals, changes } = h;
  const waiting = approvals.total + changes.length;
  const open = work.items.filter((i) => i.due && !["done", "cancelled"].includes(i.stage?.category ?? ""));
  const summary = daySummary({
    dueToday: open.filter((i) => i.due === work.today).length, overdue: open.filter((i) => i.due! < work.today).length, overdueMore: work.truncated,
    approvals: waiting, slaBreached: sla.breached, slaRisk: sla.total,
  });
  const href = (by: MyWorkGrouping, done: boolean) => hrefWith("/", { by, done: done && "1" });
  const tools = (
    <>
      <nav className="sx-seg" aria-label="Group by">
        <PrefLink className="sx-seg-opt" href={href("due", includeDone)} pref={{ key: "my_work", value: { group: "due", done: includeDone } }} aria-current={groupBy === "due" ? "page" : undefined}><CalendarClock {...ICON_SM} aria-hidden />By date</PrefLink>
        <PrefLink className="sx-seg-opt" href={href("stage", includeDone)} pref={{ key: "my_work", value: { group: "stage", done: includeDone } }} aria-current={groupBy === "stage" ? "page" : undefined}><Layers {...ICON_SM} aria-hidden />By stage</PrefLink>
      </nav>
      <PrefLink className="fx-btn fx-btn-ghost fx-btn-sm sx-tool" href={href(groupBy, !includeDone)} pref={{ key: "my_work", value: { group: groupBy, done: !includeDone } }}>
        {includeDone ? <EyeOff {...ICON_SM} aria-hidden /> : <Eye {...ICON_SM} aria-hidden />}{includeDone ? "Hide done" : "Show done"}
      </PrefLink>
    </>
  );

  return (
    <div className="wl-page sx-home">
      <PageHead overview eyebrow={longDate(work.today)} title={<>{greeting(h.hour)}, {h.firstName}</>}
        description={<span className="sx-home-summary">
            {summary ? <>You have {summary.map((p, i) => (
              <span key={p.key}>
                {i > 0 && (i === summary.length - 1 ? " and " : ", ")}
                <a href={SUMMARY_HREF[p.key]} data-tone={p.key}>{p.text}</a>
              </span>
            ))}.</> : "Nothing needs you right now."}
          </span>} />

      <div className="sx-home-grid">
        <div className="sx-home-main">
        {day}
        <section className="sx-home-main sx-mywork" aria-labelledby="work">
          <h2 id="work" className="sx-home-panel-title">My work</h2>
          {work.items.length === 0 ? (
            <>
              <div className="sx-page-tools" role="toolbar" aria-label="My work">{tools}</div>
              <EmptyState bare headingLevel={3} title="Nothing on your plate" hint="Records that name you in a person field show up here." />
            </>
          ) : (
            <WorkGroups key={href(groupBy, includeDone)} load={loadWork} groups={workPage(work.groups, "")} today={work.today} options={options} label="mywork" tools={tools}
              note={work.truncated ? <Alert tone="info">Only the first items of each kind are listed here. Open a board to see all of them.</Alert> : null} />
          )}
        </section>
        </div>

        <div className="sx-home-side">
          <section className="sx-home-panel" aria-labelledby="approvals">
            <header className="sx-home-panel-head">
              <h2 id="approvals" className="sx-home-panel-title">Waiting on you</h2>
              {waiting > 0 && <span className="sx-home-count">{waiting}</span>}
            </header>
            {waiting === 0 ? <p className="sx-home-none">No decisions waiting on you.</p>
              : <ul className="sx-home-rows">{approvals.waiting.map((a) => <Decision key={a.id} a={a} />)}
                {changes.map((c) => (
                  <li key={c.id}>
                    <Link href={`/settings/changes#proposal-${c.id}`} className="sx-home-row">
                      <span className="sx-home-row-main">
                        <span className="sx-home-row-title">{c.summary}</span>
                        <span className="sx-home-meta">{c.proposer} asked {formatRelativeTime(c.at)}. Nothing changes until you approve it.</span>
                      </span>
                    </Link>
                  </li>
                ))}</ul>}
            {approvals.total > approvals.waiting.length && <footer className="sx-home-panel-foot"><span className="sx-home-meta">{approvals.total - approvals.waiting.length} more, listed as you decide these</span></footer>}
            {approvals.asked.length > 0 && (
              <>
                <h3 className="sx-home-panel-title sx-home-panel-head">You asked for</h3>
                <ul className="sx-home-rows">{approvals.asked.map((a) => <Decision key={a.id} a={a} />)}</ul>
              </>
            )}
          </section>

          <section className="sx-home-panel" aria-labelledby="sla">
            <header className="sx-home-panel-head">
              <h2 id="sla" className="sx-home-panel-title">SLAs at risk</h2>
              {sla.total > 0 && <span className="sx-home-tally">{sla.breached > 0 && <span className="sx-home-tally-bad">{sla.breached} breached</span>}{sla.total > sla.breached && <span>{sla.total - sla.breached} at risk</span>}</span>}
            </header>
            {sla.items.length === 0 ? <p className="sx-home-none">No SLA is breached or at risk.</p> : (
              <ul className="sx-home-rows">
                {sla.items.map((s) => (
                  <li key={s.clockId}>
                    <Link href={`/records/${s.recordId}`} className="sx-home-row sx-home-sla" data-breached={s.breached || undefined}>
                      <AlarmClock {...ICON} aria-hidden className="sx-home-sla-icon" />
                      <span className="sx-home-row-main">
                        <span className="sx-home-row-title">{s.title}</span>
                        <span className="sx-home-meta"><span className="wl-mono">{s.displayId}</span>{s.boardName ? ` in ${s.boardName}` : ""}, {s.policy}</span>
                      </span>
                      <span className="sx-home-sla-left">{slaWords(s.dueAt, s.breached, now)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            {sla.total > sla.items.length && <footer className="sx-home-panel-foot"><span className="sx-home-meta">{sla.total - sla.items.length} more, on their boards</span></footer>}
          </section>
        </div>
      </div>
    </div>
  );
}

function Decision({ a }: { a: ApprovalListItem }) {
  return (
    <li>
      <Link href={`/records/${a.recordId}`} className="sx-home-row">
        <span className="sx-home-row-main">
          <span className="sx-home-row-title">{a.title}</span>
          <span className="sx-home-meta"><span className="wl-mono">{a.displayId}</span> {a.policy}{a.step ? `, ${a.step}` : ""}. {a.dueAt.getTime() < Date.now()
            ? <span className="sx-due" data-tone="late">Overdue, due {formatRelativeTime(a.dueAt)}</span>
            : <>Due {formatRelativeTime(a.dueAt)}</>}</span>
        </span>
      </Link>
    </li>
  );
}
