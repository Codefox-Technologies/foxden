import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { enumParam, textParam } from "@codefox/shared/list/params.ts";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { instructionsPages } from "@/lib/pages/instructions";
import { instructionsStarter } from "@/lib/pages/instructions-start";
import { lintSpace, type Lint, type LintPage } from "@/lib/pages/lint";
import { spaceIndex, spaceLog, type LogEntry } from "@/lib/pages/space-index";
import { canEditPages, getSpace } from "@/lib/spaces/access";
import { GardenLine } from "@/components/brain/GardenLine";
import { WriteInstructions } from "@/components/pages/WriteInstructions";
import { WaitingLine } from "@/components/waiting/WaitingLine";
import { pageGlyph } from "@/components/kinds";
import { PageGlyphIcon } from "@/components/spaces/PageGlyph";
import { DayMonth, ExactTitle } from "@/components/LocalTime";
import { PageBand } from "@/components/shell/PageBand";
import { Crumbs } from "@/components/shell/Crumbs";
import { EmptyState, PageHeader } from "@/packages/brand/react/feedback";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import { IdentCell, Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";

const VIEWS = ["index", "log", "checks"] as const;
type View = (typeof VIEWS)[number];
/** Each view named for what it gives (owner: "Index, log and checks" read as jargon); the addresses keep the old words. */
const TITLES: Record<View, string> = { index: "Page summaries", log: "History of changes", checks: "Things to tidy" };

type Params = { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata({ params, searchParams }: Params): Promise<Metadata> {
  const user = await requirePageUser();
  const space = await getSpace(getDb(), viewerOf(user), { slug: (await params).slug });
  const view = enumParam((await searchParams).view, VIEWS) ?? "index";
  return { title: space ? `${TITLES[view]} of ${space.name}` : "Not found" };
}

/** Who wrote a log entry, in the History screen's words: a person, an AI working for one, an agent, or an import. */
function who(e: LogEntry): string {
  const names = e.by.map((b) => b.name).join(", ") || "Someone";
  if (e.by.some((b) => b.kind === "agent")) return `${names}, an agent`;
  if (e.ai) return `An AI for ${names}`;
  if (e.channel === "import") return `Copied in, written by ${names}`;
  if (e.channel === "sync") return `Synced by ${names}`;
  if (e.channel === "render") return `Exported by ${names}`;
  return names;
}

const CHECKS: Array<{ key: keyof Lint["counts"]; title: string; hint: string }> = [
  { key: "orphans", title: "Pages nothing links to", hint: "Each links to nothing and nothing links to it. Link it from a page that mentions it, or link it to one." },
  { key: "unresolved_links", title: "Links to pages not written yet", hint: "A link to a page that does not exist, or is in the trash. Write the page, or change the link." },
  { key: "stale", title: "Stale pages", hint: "Unchanged for longer than this kind of space allows. Bring it up to date, or set its reviewed property to the day someone checked it." },
  { key: "duplicate_names", title: "Two pages, one name", hint: "Pages answering to the same title or alias, so a link cannot tell them apart. Merge them, or rename one." },
  { key: "no_sources", title: "Pages with no sources", hint: "It asks for sources, by its sources property or its type's template, and names none. Add where each claim came from." },
  { key: "supersedes", title: "Supersedes that fork or loop", hint: "Two pages supersede the same one, or a chain comes back on itself, so which is current is unclear." },
  { key: "backlinks_changed", title: "Older than the pages linking to them", hint: "A page linking here changed after this one did. It may need the same change." },
];

const PageLink = ({ p }: { p: Pick<LintPage, "page_id" | "title"> }) => (
  <Link href={`/p/${p.page_id}`} className="lib-row-title">
    {p.title}
  </Link>
);

/**
 * A space's index, log and checks (build phase release 5, items 2 and 6): the index lists its pages by section with a
 * line each, the log what changed and who, newest first, and the checks what to tidy (lib/pages/lint.ts), all made from
 * its versions as they are read, never kept by hand. The same views agents read over MCP (list_pages' view, lint), and
 * only what the person can read: a space they cannot read is a 404.
 */
export default async function SpaceContentsPage({ params, searchParams }: Params) {
  const user = await requirePageUser();
  const viewer = viewerOf(user);
  const space = await getSpace(getDb(), viewer, { slug: (await params).slug });
  if (!space) notFound();
  const sp = await searchParams;
  const view = enumParam(sp.view, VIEWS) ?? "index";
  const instructions = (await instructionsPages(getDb(), viewer, [space])).get(space.id);
  // The page its own instructions would start from, for someone who may add a page here and while it has none of its own.
  const starter = instructions?.from !== "space" && canEditPages(space) ? await instructionsStarter(getDb(), viewer, space.id) : null;
  const here = `/s/${space.slug}/contents`;

  const [index, log, lint] = await Promise.all([
    view === "index" ? spaceIndex(getDb(), viewer, space.id) : null,
    view === "log" ? spaceLog(getDb(), viewer, space.id, { limit: 50, before: textParam(sp.before) ?? null }) : null,
    view === "checks" ? lintSpace(getDb(), viewer, space.id, { limit: 100 }) : null,
  ]);
  const total = lint ? Object.values(lint.counts).reduce((a, b) => a + b, 0) : 0;
  const description: Record<View, string> = {
    index: "Every page by section, with its description or first sentence. Made from the pages as they are now.",
    log: "Every version saved here, newest first, and who wrote it.",
    checks: total ? `${total} ${total === 1 ? "thing" : "things"} to tidy, found with no AI in what you can read.` : "Nothing to tidy.",
  };

  return (
    <div className="lib-page">
      <Crumbs items={[{ label: space.name, href: `/s/${space.slug}` }, { label: TITLES[view] }]} />
      <PageBand>
        <PageHeader title={TITLES[view]} description={description[view]} />
        <SegmentedLinks
          label={`${space.name}'s summaries, history and things to tidy`}
          variant="underline"
          current="page"
          value={view}
          options={VIEWS.map((v) => ({ value: v, label: TITLES[v] }))}
          href={(v) => (v === "index" ? here : `${here}?view=${v}`)}
        />
        {/* What AI agents are told about this space, in a person's words, with the way to write it where there is one. */}
        <p className="lib-scope">
          {instructions?.from === "space" ? (
            <span className="lib-part">
              AI agents read <Link href={`/p/${instructions.page_id}`}>{instructions.title}</Link> before they write here. Change that page to change how they work.
            </span>
          ) : instructions ? (
            <span className="lib-part">
              AI agents read <Link href={`/p/${instructions.page_id}`}>{instructions.title}</Link> before they write here, as they do in all {space.type?.plural}.
              {starter ? " This space can have instructions of its own instead." : ""}
            </span>
          ) : (
            <span className="lib-part">
              {starter
                ? "AI agents have no instructions for this space yet. Write them a page on how its pages are organised and kept, and they read it before they write here."
                : user.role === "admin"
                  ? <>AI agents have no instructions for this space yet. Add the starter templates in <Link href="/settings/templates">Settings, Templates</Link>, and you can write them from here.</>
                  : "AI agents have no instructions for this space yet. Someone who can manage Vulpes can add the template they start from."}
            </span>
          )}
        </p>
        {starter && <WriteInstructions spaceId={space.id} label={instructions ? "Write this space's own" : "Write instructions"} />}
        {view === "checks" && <GardenLine viewer={viewer} space={space} />}
        {view === "checks" && <WaitingLine viewer={viewer} space={space} as="line" />}
      </PageBand>

      {index && (
        <section className="lib-section" aria-label="Index">
          {index.sections.length ? (
            index.sections.map((s) => (
              <section key={s.page_id ?? "top"} className="lib-section" aria-labelledby={`index-${s.page_id ?? "top"}`}>
                <h2 id={`index-${s.page_id ?? "top"}`}>{s.title}</h2>
                {s.summary && <p className="fx-hint">{s.summary}</p>}
                <ul className="lib-rows lib-rows-ruled">
                  {s.pages.map((p) => (
                    <li key={p.page_id} className="lib-row-item" style={p.depth ? { paddingInlineStart: `${p.depth * 1.25}rem` } : undefined}>
                      <PageGlyphIcon glyph={pageGlyph({ kind: p.kind, folder: p.folder })} template={p.template ?? null} />
                      <PageLink p={p} />
                      <span className="lib-row-meta">{p.summary ?? (p.folder ? "A folder" : "")}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ))
          ) : (
            <EmptyState bare title="No pages yet" hint="The index lists each page here once there is one." />
          )}
          {index.truncated && <p className="fx-hint">The first {index.sections.reduce((n, s) => n + s.pages.length, 0)} of {index.pages} pages are listed.</p>}
        </section>
      )}

      {log && log !== "invalid" && (
        <section className="lib-section" aria-label="Log">
          {log.entries.length ? (
            <Table caption={`What changed in ${space.name}`} layout="fixed" density="compact" stack="line">
              <THead>
                <Tr>
                  <Th width={110}>When</Th>
                  <Th>Page</Th>
                  <Th>Who</Th>
                  <Th>Note</Th>
                </Tr>
              </THead>
              <TBody>
                {log.entries.map((e) => (
                  <Tr key={`${e.page_id}:${e.version}`}>
                    <Td label="When">
                      <ExactTitle at={e.at}>
                        <DayMonth at={e.at} />
                      </ExactTitle>
                    </Td>
                    <Td>
                      <IdentCell title={<Link href={`/p/${e.page_id}/history`}>{e.title}</Link>} titleText={e.title} sub={e.made ? "Made" : `Version ${e.version}`} />
                    </Td>
                    <Td label="Who">{who(e)}</Td>
                    <Td label="Note">
                      {e.note ?? ""}
                      {e.name ? ` (named ${e.name})` : ""}
                    </Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          ) : (
            <EmptyState bare title="Nothing saved yet" hint="Each version saved here is listed, newest first." />
          )}
          {log.next && (
            <p>
              <Link href={`${here}?view=log&before=${encodeURIComponent(log.next)}`} className="fx-btn">
                Older
              </Link>
            </p>
          )}
        </section>
      )}
      {log === "invalid" && <EmptyState bare title="That page of the log is not one" hint="Go back to the newest." action={<Link href={`${here}?view=log`}>The newest</Link>} />}

      {lint &&
        (total ? (
          CHECKS.filter((c) => lint.counts[c.key] > 0).map((c) => (
            <section key={c.key} className="lib-section" aria-labelledby={`check-${c.key}`}>
              <h2 id={`check-${c.key}`}>
                {c.title} ({lint.counts[c.key]})
              </h2>
              <p className="fx-hint">{c.hint}</p>
              <ul className="lib-rows lib-rows-ruled">
                {c.key === "orphans" && lint.orphans.map((p) => <li key={p.page_id} className="lib-row-item"><PageLink p={p} /></li>)}
                {c.key === "unresolved_links" &&
                  lint.unresolved_links.map((u) => (
                    <li key={`${u.space}:${u.title}`} className="lib-row-item">
                      <span className="lib-unresolved">{u.title}</span>
                      <span className="lib-row-meta">linked from {u.from.map((f) => f.title).join(", ")}</span>
                    </li>
                  ))}
                {c.key === "stale" &&
                  lint.stale.map((p) => (
                    <li key={p.page_id} className="lib-row-item">
                      <PageLink p={p} />
                      {p.changed_at && (
                        <span className="lib-row-meta">
                          last changed <DayMonth at={p.changed_at} />
                        </span>
                      )}
                    </li>
                  ))}
                {c.key === "duplicate_names" &&
                  lint.duplicate_names.map((d) => (
                    <li key={d.name} className="lib-row-item">
                      <span className="lib-row-title">{d.name}</span>
                      <span className="lib-row-meta">
                        {d.pages.map((p, i) => (
                          <span key={p.page_id}>
                            {i > 0 && ", "}
                            <Link href={`/p/${p.page_id}`}>{p.title}</Link>
                            {p.as === "alias" && " (an alias)"}
                          </span>
                        ))}
                      </span>
                    </li>
                  ))}
                {c.key === "no_sources" && lint.no_sources.map((p) => <li key={p.page_id} className="lib-row-item"><PageLink p={p} /></li>)}
                {c.key === "supersedes" &&
                  lint.supersedes.map((s, i) => (
                    <li key={i} className="lib-row-item">
                      <span className="lib-row-title">{s.problem === "fork" ? "Superseded twice" : "A loop"}</span>
                      <span className="lib-row-meta">
                        {s.pages.map((p, j) => (
                          <span key={p.page_id}>
                            {j > 0 && ", "}
                            <Link href={`/p/${p.page_id}`}>{p.title}</Link>
                          </span>
                        ))}
                      </span>
                    </li>
                  ))}
                {c.key === "backlinks_changed" &&
                  lint.backlinks_changed.map((p) => (
                    <li key={p.page_id} className="lib-row-item">
                      <PageLink p={p} />
                      <span className="lib-row-meta">Changed since: {p.linked_from.map((f) => f.title).join(", ")}</span>
                    </li>
                  ))}
              </ul>
            </section>
          ))
        ) : (
          <EmptyState bare moment="success" title="Nothing to tidy" hint="Every page is linked, sourced where it asks to be, and up to date." />
        ))}
    </div>
  );
}
