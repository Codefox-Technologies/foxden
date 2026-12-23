import Link from "next/link";
import { Avatar } from "@/packages/brand/react/Avatar";
import { EmptyState } from "@/packages/brand/react/feedback";
import { JobTimeline } from "@/packages/brand/react/JobTimeline";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import { capabilitiesOf } from "@/lib/access/capabilities";
import { hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { PageHead } from "@/components/shell/PageHead";
import { requirePageActor } from "@/lib/auth/page";
import { listProjects, ONE_PERSON, workByPerson, type PersonWork, type Project } from "@/lib/core/projects/projects";
import { withReadSnapshot } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import { dueLabel } from "@/lib/ui/home-view";
import { counted as n, ledBy } from "@/lib/ui/project-words";

export const dynamic = "force-dynamic";
export const metadata = { title: "Projects" };

const VIEWS = [{ value: "time", label: "By time" }, { value: "person", label: "By person" }] as const;

export default async function ProjectsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePageActor("/projects");
  const sp = await searchParams;
  const who = textParam(sp.who);
  const only = who && isUuid(who) ? who : undefined;
  const byPerson = textParam(sp.by) === "person" || !!only;
  const finished = textParam(sp.finished) === "1";
  const start = actor.channel === "ui" && capabilitiesOf(actor).has("config.propose")
    ? <Link className="fx-btn fx-btn-primary" href="/projects/new">New project</Link> : undefined;
  const tools = (
    <div className="sx-page-tools" role="toolbar" aria-label="Projects">
      <SegmentedLinks label="Show" options={VIEWS} value={byPerson ? "person" : "time"} href={(v) => hrefWith("/projects", { by: v === "person" && v })} />
    </div>
  );

  if (byPerson) {
    const { today, people } = await withReadSnapshot((tx) => workByPerson(tx, actor, only));
    const late = people.filter((p) => p.id && p.late).length;
    return (
      <div className="wl-page">
        <PageHead title="Projects" actions={start} description={only ? <Link href="/projects?by=person">Show everyone</Link>
          : !people.length ? undefined : late ? `${n(late, "person")} ${late === 1 ? "has" : "have"} late work.`.replace("persons", "people") : "Nobody has late work."} />
        {tools}
        {people.length ? people.map((p) => <Person key={p.id ?? "nobody"} person={p} today={today} one={!!only} />)
          : <EmptyState title="No open work" hint={only ? "Nothing open names this person on a board you can see." : "Open tasks with a person on them show up here."} />}
      </div>
    );
  }

  const { today, projects } = await withReadSnapshot((tx) => listProjects(tx, actor));
  const done = projects.filter((p) => p.state === "done");
  const live = projects.filter((p) => p.state !== "done");
  const late = live.filter((p) => p.state === "late").length;
  const shown = finished ? projects : live;
  return (
    <div className="wl-page">
      <PageHead title="Projects" actions={start} description={!live.length ? undefined
        : late ? `${late.toLocaleString("en-GB")} of ${n(live.length, "project")} ${late === 1 ? "has" : "have"} late work.` : `Nothing is late in ${n(live.length, "project")}.`} />
      {tools}
      {shown.length ? <JobTimeline label="Projects" today={today} jobs={shown.map(job)} />
        : <EmptyState title={done.length ? "Every project is finished" : "No projects yet"} hint={done.length ? undefined : "Every board you can open shows here as a project, with its dates and its work done."} />}
      {done.length > 0 && <p><Link href={hrefWith("/projects", { finished: !finished && "1" })}>{finished ? "Hide finished projects" : `Show ${n(done.length, "finished project")}`}</Link></p>}
    </div>
  );
}

function job(p: Project) {
  return {
    id: p.boardId, name: p.name, href: `/b/${p.key}`,
    detail: ledBy(p.lead, p.client),
    start: p.start, end: p.end, done: p.total ? p.done / p.total : 0, late: p.state === "late",
    note: p.state === "late" ? `${n(p.late, "task")} late, first: ${p.next}` : p.state === "empty" ? "No tasks yet" : p.next ? `Next: ${p.next}` : undefined,
  };
}

function Person({ person: p, today, one }: { person: PersonWork; today: string; one: boolean }) {
  const id = `person-${p.id ?? "nobody"}`;
  const name = p.id ? p.name ?? "Someone who left" : "Nobody";
  const rest = p.open - p.tasks.length;
  return (
    <section className="sx-pane" aria-labelledby={id}>
      <header className="sx-pane-head">
        {p.id && <Avatar name={name} person={p.id} label="" />}
        <h2 id={id} className="sx-pane-title">{name}</h2>
        <span className="sx-pane-count">{p.late > 0 && <span className="sx-due" data-tone="late">{p.late} late, </span>}{p.open} open</span>
      </header>
      <ul className="sx-rows">
        {p.tasks.map((t) => (
          <li key={t.recordId}>
            <Link className="sx-row" href={`/records/${t.recordId}`}>
              <span className="sx-row-main"><span className="sx-row-title">{t.title}</span>{t.boardName && <span className="sx-row-meta">{t.boardName}</span>}</span>
              <span className="sx-due" data-tone={t.due && t.due < today ? "late" : t.due === today ? "today" : undefined}>
                {!t.due ? "No date" : t.due < today ? `Late, due ${dueLabel(t.due, today).replace("Yesterday", "yesterday")}` : dueLabel(t.due, today)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {rest > 0 && p.id && <p className="sx-pane-note">{one ? `The first ${ONE_PERSON} are listed.` : <Link href={hrefWith("/projects", { who: p.id })}>Show all {p.open.toLocaleString("en-GB")}</Link>}</p>}
      {rest > 0 && !p.id && <p className="sx-pane-note">{rest.toLocaleString("en-GB")} more name nobody.</p>}
    </section>
  );
}
