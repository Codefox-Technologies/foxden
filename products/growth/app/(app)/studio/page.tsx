import type { Metadata } from "next";
import NextLink from "next/link";
import { buttonClass, Chip } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { AI_WORDS, aiNotReady } from "@/lib/ai/client";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { adminConnected } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { listTemplates } from "@/lib/design/templates";
import { countDiscarded, draftPlaces, listDrafts } from "@/lib/studio/drafts";
import { listAccounts } from "@/lib/social/accounts";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import { listRoutines, routineSeenByOthers } from "@/lib/studio/routines";
import { findMaterial, parseMaterialId, readMaterial, type MaterialItem } from "@/lib/studio/material/client";
import { adminSighting, screenPresence } from "@/lib/studio/material/screen-presence";
import { sentCampaigns } from "@/lib/studio/past";
import { getStudioSettings, materialOn, sourceStates } from "@/lib/studio/settings";
import { getVoice } from "@/lib/studio/voice";
import { ROUTINE_COPY, STUDIO_COPY, VOICE_FROM_SITE, WORDS_REFUSE, whenWords } from "@/lib/studio/words";
import { companyBrand } from "@/lib/settings/workspace";
import { listTestimonials, testimonialUse } from "@/lib/feedback/testimonials";
import { DraftCards } from "@/components/studio/DraftCards";
import { IdeasCard } from "@/components/listening/IdeasCard";
import { AdminSighting } from "@/components/studio/AdminSighting";
import { MaterialCard } from "@/components/studio/MaterialCard";
import { VoiceCard, voiceSummary } from "@/components/studio/VoiceCard";
import { WriteCard } from "@/components/studio/WriteCard";
import { WriteCardOff } from "@/components/studio/Desk";
import { RoutineSwitch } from "@/components/studio/RoutineForm";
import { switchRoutineAction } from "./routines/actions";
import { createBlogPostDraftAction, createDraftAction, createPostDraftAction } from "./actions";
import { pageStudio } from "../pages/studio";
import { listPages } from "@/lib/pages/pages";
import { PagePress } from "@/components/studio/press/PagePress";
import { BlogPostPress } from "@/components/studio/press/BlogPostPress";
import { PageHead } from "@/components/shell/PageHead";
import { PracticeAiNote } from "@/components/ai/PracticeAiNote";
import { zoneWhole } from "@/components/studio/zone-whole";
import { Routine } from "./Routine";

export const metadata: Metadata = { title: "Studio" };
export const dynamic = "force-dynamic";

/**
 * Studio (DESIGN 4.2, drawn as the design trial's place where things get made): the desk (it drafts only while Foxden
 * Admin's AI would serve a draft; otherwise it is drawn disabled with the gateway's true line, and asks nothing), the
 * material it reads as cards, the viewer's own drafts as cards with their state (discarded ones behind a link), and
 * beside them the brand voice and the routines. Drawn with AI on or off, and nothing here ever sends anything.
 */
const KIND_OF_SOURCE = { calls: "call", meetings: "meeting", pages: "page" } as const;
const KIND_WORD = { call: "A call", meeting: "A meeting", page: "A page" } as const;
/** How a picked piece of material is named under its title: "A call", or for a mention who wrote it and where. */
const pickedSub = (m: MaterialItem) => (m.kind === "mention" || m.app === "growth" ? (m.detail ?? "What someone wrote") : `${KIND_WORD[m.kind]}`);
/** What a routine makes, as its row's mark. */
const MAKES_ICON = { email: "mail", post: "megaphone", page: "layout" } as const;

const DRAFT_KINDS = ["all", "email", "post", "page", "blog_post"] as const;
type DraftKindFilter = (typeof DRAFT_KINDS)[number];

export default async function StudioPage({ searchParams }: { searchParams: Promise<{ show?: string; kind?: string; q?: string; material?: string | string[]; drafts?: string; routine?: string }> }) {
  const user = await requirePageUser();
  const db = getDb();
  const params = await searchParams;
  const discardedView = params.show === "discarded";
  const draftKind: DraftKindFilter = (DRAFT_KINDS as readonly string[]).includes(params.drafts ?? "") ? (params.drafts as DraftKindFilter) : "all";
  const [notReady, drafts, discarded, routines, voice, brand] = await Promise.all([
    aiNotReady("best"),
    listDrafts(db, user, { state: discardedView ? "discarded" : "open", ...(draftKind !== "all" ? { kind: draftKind } : {}) }),
    countDiscarded(db, user),
    listRoutines(db, user),
    getVoice(db),
    companyBrand(),
  ]);
  const ready = notReady === null;
  const letter = brand?.accent ? { accent: brand.accent } : undefined;
  const manager = canManage(user) && user.kind !== "agent";
  const [templates, past, agreed, accounts] = ready
    ? await Promise.all([listTemplates(db), sentCampaigns(db, 20), listTestimonials(db, { filter: "agreed", limit: 50 }), listAccounts(db, user, { whose: "everyone" })])
    : [[], [], { rows: [] }, []];
  // Where a post may go: the company's accounts, and the person's own (an assistant only the company's).
  const postAccounts = accounts.filter((a) => a.state !== "disconnected" && (a.whose === "company" || (a.whose === "mine" && user.kind !== "agent"))).map((a) => ({ id: a.id, label: `${a.networkLabel}, ${a.handle}${a.whose === "mine" ? " (yours)" : ""}`, network: a.network, networkName: a.networkLabel, broken: a.state === "broken" }));
  const places = await draftPlaces(db, drafts);
  // A page from the Write card (studio-2, DESIGN 4.10): the New page dialog's own press.
  const pagePress = ready ? await pageStudio(db, user, await listPages(db, {})) : null;
  const connected = adminConnected();
  // Material off on this server: the page writes from a brief, a past email and the voice, and names no source.
  const reading = materialOn();
  // Material: only the kinds the studio may reach; the Material card is drawn when one is.
  const reachable = sourceStates(await getStudioSettings(db)).filter((s) => s.connected);
  const kinds = reachable.map((s) => KIND_OF_SOURCE[s.source]);
  const kind = (kinds as string[]).includes(params.kind ?? "") ? (params.kind as (typeof kinds)[number]) : "all";
  const q = (params.q ?? "").slice(0, 200);
  const presence = kinds.length ? await screenPresence() : undefined;
  const found = kinds.length && !discardedView ? await findMaterial(user, { kinds: kind === "all" ? kinds : [kind], q }, { presence }) : { items: [], unavailable: [] };
  // Signed in through Admin, yet refused at the screen: Admin has not seen this browser lately (a first visit after a
  // break). The browser lets Admin see it and the page is drawn again; the card never says "not signed in" meanwhile.
  const sighting = adminSighting();
  const unseen = presence?.kind === "session" && sighting !== null && found.unavailable.some((u) => u.why === "not_allowed");
  const picked = [...new Set([params.material ?? []].flat())].filter((id) => parseMaterialId(id)).slice(0, 5);
  const pickedItems = await Promise.all(
    picked.map(async (id): Promise<MaterialItem | null> => {
      const listed = found.items.find((m) => m.id === id);
      if (listed) return listed;
      const m = await readMaterial(user, id, { presence });
      // A mention (an idea's Draft from this) names who wrote it and where: shown here, never stored on the draft.
      const detail = m && typeof m === "object" && m.heard ? `What ${m.heard.author ?? "someone"} wrote, from ${m.heard.source}` : null;
      return m && typeof m === "object" ? { id, app: parseMaterialId(id)!.app, kind: m.kind, title: m.title, detail, at: m.at, url: m.url } : null;
    }),
  );
  const pickedLink = (without: string) => {
    const p = new URLSearchParams();
    if (kind !== "all") p.set("kind", kind);
    if (q) p.set("q", q);
    for (const id of picked) if (id !== without) p.append("material", id);
    return p.size ? `/studio?${p}` : "/studio";
  };

  const header = <PageHead composition="overview" title={STUDIO_COPY.title} description={reading ? STUDIO_COPY.description : STUDIO_COPY.descriptionAlone} band={<PracticeAiNote />} />;

  if (discardedView) {
    return (
      <>
        {header}
        <div className="growth-body">
          <SectionHead
            title="Discarded"
            count={discarded}
            aside="Kept 90 days, then gone. Restore brings one back."
            actions={
              <NextLink className={buttonClass({ variant: "ghost", size: "sm" })} href="/studio">
                Back to your drafts
              </NextLink>
            }
          />
          {drafts.length ? <DraftCards drafts={drafts} label="Discarded drafts" brand={letter} places={places} /> : <EmptyState headingLevel={2} title="Nothing discarded" hint="Kept for 90 days." />}
        </div>
      </>
    );
  }

  // Every routine, beside the drafts: one's own with when it runs and its next run, someone else's with its name, its
  // owner and when it runs only (the studio review's finding 7), and a switch to turn it off for a person who can manage
  // the app.
  const shownRoutines = routines.map((r) => {
    const mine = r.ownerId === user.id;
    const seen = mine ? null : routineSeenByOthers(r, r.ownerName, user);
    return {
      id: r.id,
      name: r.name,
      makes: r.makes,
      when: zoneWhole(seen ? `${seen.ownerName}'s. ${seen.when}` : whenWords(r.schedule, r.timeZone)),
      next: !seen && ready && r.on && !r.pausedReason ? r.nextRunAt : null,
      trail: !ready ? (
        <Chip size="sm" tone="quiet">
          Paused
        </Chip>
      ) : mine || (manager && r.on) ? (
        <RoutineSwitch key={String(r.on)} bare on={r.on} name={r.name} toggle={switchRoutineAction.bind(null, r.id)} />
      ) : seen?.on !== undefined ? (
        <Chip size="sm" tone={r.on ? "success" : "quiet"}>
          {r.on ? "On" : "Off"}
        </Chip>
      ) : undefined,
    };
  });
  const nothing = !ready && drafts.length === 0 && kinds.length === 0;
  return (
    <>
      {header}
      <div className="growth-body">
        <div className="growth-studio">
          <div className="growth-studio-main">
            {ready ? (
              <WriteCard
                action={createDraftAction}
                postAction={createPostDraftAction}
                accounts={postAccounts}
                extra={
                  pagePress
                    ? [
                        { value: "page", label: "Page", form: <PagePress {...pagePress} /> },
                        // A blog post (the blog's DESIGN 4.10): the page's way of picking what it writes from, its own words.
                        { value: "blog_post", label: "Blog post", form: <BlogPostPress action={createBlogPostDraftAction} tabs={pagePress.tabs} pick={pagePress.pick} {...(pagePress.inbox ? { inbox: pagePress.inbox } : {})} /> },
                      ]
                    : undefined
                }
                inbox={sighting?.inbox}
                quotes={agreed.rows.flatMap((t) => {
                  const use = testimonialUse(t);
                  return use.ok ? [{ id: t.id, words: use.words, by: use.attribution || WORDS_REFUSE.unnamed }] : [];
                })}
                picked={pickedItems.flatMap((m) => (m ? [{ id: m.id, title: m.title, sub: pickedSub(m), removeHref: pickedLink(m.id), kind: m.kind }] : []))}
                starts={{
                  campaigns: past.map((c) => ({ value: `campaign:${c.id}`, label: c.name })),
                  templates: templates.map((t) => ({ value: `template:${t.id}`, label: t.name })),
                }}
              />
            ) : (
              <WriteCardOff line={AI_WORDS[notReady]} />
            )}
            {kinds.length ? (
              <>
                {unseen ? <AdminSighting inbox={sighting!.inbox} admin={sighting!.admin} /> : null}
                <MaterialCard items={found.items} unavailable={unseen ? found.unavailable.filter((u) => u.why !== "not_allowed") : found.unavailable} kinds={kinds} kind={kind} q={q} picked={picked} canUse={ready} />
              </>
            ) : reading && !connected ? (
              <section className="growth-material">
                <SectionHead title="Material" aside="Appears here once connected to Foxden Admin." />
              </section>
            ) : null}
            {/* Listening's ideas (listening's DESIGN 3.10): what people wrote, kept as worth a post; null when none. */}
            <IdeasCard user={user} canDraft={ready} />
            <section className="growth-material growth-studio-drafts" aria-labelledby="growth-drafts-title">
              <SectionHead
                id="growth-drafts-title"
                title="Your drafts"
                count={drafts.length || undefined}
                actions={
                  discarded ? (
                    <NextLink className={buttonClass({ variant: "ghost", size: "sm" })} href="/studio?show=discarded">
                      {`${discarded} discarded`}
                    </NextLink>
                  ) : undefined
                }
              />
              {drafts.length || draftKind !== "all" ? (
                <SegmentedLinks
                  label="Kind"
                  size="sm"
                  value={draftKind}
                  href={(v) => (v === "all" ? "/studio" : `/studio?drafts=${v}`)}
                  options={[
                    { value: "all", label: "All" },
                    { value: "email", label: "Emails" },
                    { value: "post", label: "Posts" },
                    { value: "page", label: "Pages" },
                    { value: "blog_post", label: "Blog posts" },
                  ]}
                />
              ) : null}
              {drafts.length ? (
                <DraftCards drafts={drafts} label="Your drafts" brand={letter} places={places} />
              ) : draftKind !== "all" ? (
                <EmptyState bare filtered title="No drafts of this kind" />
              ) : nothing ? (
                <EmptyState bare title="Nothing to write from yet" hint={!reading ? STUDIO_COPY.materialOffEmpty : connected ? STUDIO_COPY.connectedEmpty : STUDIO_COPY.aloneEmpty} />
              ) : (
                <p className="growth-muted">{ready ? "No drafts yet. Say what an email should say, and the studio drafts it here." : "No drafts yet."}</p>
              )}
            </section>
          </div>
          <aside className="growth-studio-aside" aria-label="Your voice and routines">
            <VoiceCard
              voice={voiceSummary(voice)}
              edit={manager ? { href: "/settings/studio#voice", label: voice ? "Edit" : STUDIO_COPY.setVoice } : voice ? { href: "/settings/studio#voice", label: "Open" } : undefined}
              {...(manager && ready ? { fromSite: { href: "/settings/studio#voice-from-site", label: VOICE_FROM_SITE.cardLink } } : {})}
            />
            <section className="growth-routines" aria-labelledby="growth-routines-title">
              <div className="growth-routines-head">
                <h2 className="growth-routines-title" id="growth-routines-title">
                  Routines
                </h2>
                {ready ? (
                  <Link asChild>
                    <NextLink href="/studio?routine=new" scroll={false}>New routine</NextLink>
                  </Link>
                ) : null}
              </div>
              {shownRoutines.length ? (
                <ul className="growth-routines-list">
                  {shownRoutines.map((r) => (
                    <li key={r.id} className="growth-routine-row">
                      <span className="growth-routine-mark" aria-hidden="true">
                        <Icon name={MAKES_ICON[r.makes]} size={16} />
                      </span>
                      <span className="growth-routine-text">
                        <NextLink className="growth-routine-name" href={`/studio?routine=${r.id}`} scroll={false}>
                          {r.name}
                        </NextLink>
                        <span className="growth-routine-when">
                          {r.when}
                          {r.next ? (
                            <>
                              . <span className="growth-nowrap">Next <LocalTime at={r.next} format="relative" /></span>
                            </>
                          ) : null}
                        </span>
                      </span>
                      {r.trail}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="growth-muted">{ready ? ROUTINE_COPY.emptyReady : ROUTINE_COPY.emptyOff}</p>
              )}
              {!ready && shownRoutines.length ? <p className="growth-muted">{ROUTINE_COPY.pausedOff}</p> : null}
            </section>
          </aside>
        </div>
      </div>
      {params.routine ? <Routine user={user} id={params.routine} closeHref="/studio" /> : null}
    </>
  );
}

