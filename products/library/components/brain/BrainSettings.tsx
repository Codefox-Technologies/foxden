/**
 * Settings, Brain (B1), an admin's: how the brain is doing (problems first), who it acts as, each part's
 * switch, state and options, the run log, and the agents chosen to read the daily report (0102). Every part has one card; a part's own state and words are its card's
 * (./cards/<capability>.tsx), drawn by BrainPartForm (./BrainForms.tsx). What each part waits for and the summary are
 * ./brain-state.ts's; the short lines are ./brain-words.ts's. Every sentence the screen said before is kept, word for
 * word, under each part's More, and describe_brain still returns them.
 */
import { formatRelativeTime } from "@codefox/shared/format";
import { and, eq, isNull } from "drizzle-orm";
import type { ReactNode } from "react";
import { Person } from "@/packages/brand/react/Avatar";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { Card, Chip } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Facts, KeyFacts, type FactItem, type KeyFactItem } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { List, ListItem } from "@/packages/brand/react/List";
import { Accordion } from "@/packages/brand/react/Navigation";
import { Alert } from "@/packages/brand/react/Notice";
import { Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import roomStyles from "@/components/rooms/rooms.module.css";
import { AI_NOT_READY, aiReady, aiStatus } from "@/lib/ai/status";
import { IDENTITY_WORDS, namedIdentity } from "@/lib/brain/identity";
import { REPORT_REACH, REPORT_WHAT, reportReaders } from "@/lib/brain/report-readers";
import { gardenOptions, suggestsByDefault } from "@/lib/brain/garden/options";
import { MOMENT_IDS, MOMENTS, momentOptions } from "@/lib/brain/moments/registry";
import { momentViews } from "@/lib/brain/moments/status";
import { AI_FAILURE_WORDS, listRuns, QUESTION_OUTCOMES, type RunView } from "@/lib/brain/runs";
import { makeSpacesWords } from "@/lib/brain/listen/company-space";
import { callCounts, waitingReasons } from "@/lib/brain/listen/waiting";
import { BRAIN_CAPABILITIES, brainWords, CALL_CHOICE_WORDS, CAPABILITIES, followupOptions, listenOptions, OFF_WORDS, orgSwitches, pageOptions, partTitle, STAGE_WORDS, UNMATCHED_WORDS, type BrainCapability, type BrainWords, type OrgSwitch } from "@/lib/brain/settings";
import { adminConnected, arcticSecret, capePeer, env, fennecPeer } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { listSpaces, type Viewer } from "@/lib/spaces/access";
import { companyType } from "@/lib/spaces/types";
import { serverSetupUrl } from "@/lib/settings/workspace";
import { BrainIdentityForm, BrainPartForm, BrainReportForm, BrainReportRemove, type MomentRow, type PartView } from "./BrainForms";
import { brainHeadline, brainProblems, momentTone, momentWait, partTone, partWaits, runNeedsLook, type BrainFacts } from "./brain-state";
import { CALL_CHOICE_LINES, makeSpacesLines, MOMENT_LINES, PART_LINES, runReasonWords, STAGE_WHO } from "./brain-words";
import { BriefCard } from "./cards/brief";
import { FollowupCard } from "./cards/followup";
import { GardenCard } from "./cards/garden";
import { ListenCard } from "./cards/listen";
import { MomentsCard } from "./cards/moments";
import type { CardParts } from "./cards/types";

type CardContext = { organisationId: string; words: BrainWords; reasons: Awaited<ReturnType<typeof waitingReasons>>; moments: Awaited<ReturnType<typeof momentViews>> };
const CARDS: Partial<Record<BrainCapability, (p: CardContext) => CardParts | Promise<CardParts>>> = {
  listen: ListenCard,
  followup: FollowupCard,
  brief: BriefCard,
  garden: GardenCard,
  moments: ({ moments }) => MomentsCard({ views: moments }),
};

const AI_WORDS = { required: "Needs AI.", optional: "Works without AI; AI adds an extra.", none: "Uses no AI." } as const;

/** What one question to the model came to, for the run log: the page (where the admin may open it), the outcome, the counts and the model's reason. */
function questionLine(q: RunView["questions"][number]): string {
  const counts = [q.edits ? `${q.edits} ${q.edits === 1 ? "edit" : "edits"}` : null, q.unfit ? `${q.unfit} that did not fit` : null, q.refusal === "held" ? "held back while the space's suggestions wait" : q.refusal ? `the page said ${q.refusal}` : null].filter(Boolean).join(", ");
  return `${q.title ?? "A page you cannot open"}: ${QUESTION_OUTCOMES[q.outcome] ?? q.outcome}${counts ? ` (${counts})` : ""}${q.reason ? `. "${q.reason}"` : ""}`;
}

const when = (d: Date) => formatRelativeTime(d, { dateAfterDays: 7 });
/** How many of the latest runs the log shows before its fold. */
const RUNS_SHOWN = 5;
const callCount = (n: number) => `${n} ${n === 1 ? "call" : "calls"}`;
const RESULT: Record<string, { tone: "success" | "warning" | "danger" | "info"; words: string }> = {
  done: { tone: "success", words: "Done" },
  stopped: { tone: "warning", words: "Stopped" },
  failed: { tone: "danger", words: "Failed" },
  running: { tone: "info", words: "Running" },
};

export async function BrainSettings({ admin }: { admin: Viewer }) {
  const db = getDb();
  const e = env();
  const switches = await orgSwitches(db, admin.organisationId);
  const words = await brainWords(db, admin.organisationId);
  const named = await namedIdentity(db, admin.organisationId);
  const agents = await db
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(and(eq(users.organisationId, admin.organisationId), eq(users.kind, "agent"), isNull(users.deactivatedAt)))
    .orderBy(users.name);
  const readers = await reportReaders(db, admin.organisationId);
  const ai = aiStatus(e);
  // Connected is not served: a fresh Admin holds no AI key and answers every call with a refusal (`aiReady`).
  const served = !ai.offWords && (await aiReady("best", { env: e }));
  const runs = await listRuns(db, admin, { limit: 20 });
  const fresh = await suggestsByDefault(db, admin.organisationId);
  // Where calls with no company may go: a shared space the admin can open (never a personal space or a mirror).
  const callSpaces = (await listSpaces(db, admin)).filter((sp) => sp.kind === "shared").map((sp) => ({ id: sp.id, name: sp.name }));
  const listen = listenOptions(switches.listen.options);
  const makeWords = await makeSpacesWords(db, admin.organisationId, words);
  const identityWords = named ? (named.active ? `Acts as ${named.name} (${named.email}), ${named.madeHere ? "an agent Vulpes made, owned by a manager" : "an agent from Foxden Admin"}.` : IDENTITY_WORDS.suspended) : adminConnected(e) ? IDENTITY_WORDS.none : "Vulpes makes its own agent, owned by a manager, the first time the brain needs one.";
  const reasons = await waitingReasons(db, admin, words);
  const counts = await callCounts(db, admin.organisationId);
  const moments = await momentViews(db, admin.organisationId, words, e);
  const linkedType = await companyType(db, admin.organisationId);
  const now = new Date();

  const facts: BrainFacts = {
    on: Object.fromEntries(BRAIN_CAPABILITIES.map((c) => [c, switches[c].on])) as Record<BrainCapability, boolean>,
    aiOn: served,
    aiConnected: !ai.offWords,
    identity: named ? (named.active ? "named" : "suspended") : adminConnected(e) ? "none" : "later",
    arctic: !!arcticSecret(e),
    fennec: !!fennecPeer(e),
    cape: !!capePeer(e),
    admin: adminConnected(e),
    setupUrl: serverSetupUrl(),
  };
  const waitingCalls = reasons.reduce((t, r) => t + r.count, 0);
  const problems = brainProblems(facts, words, { moments, waitingCalls, waitingMost: reasons[0] ?? null, runs, failureWords: AI_FAILURE_WORDS, when, now });
  const headline = brainHeadline(facts, problems);
  const onCount = BRAIN_CAPABILITIES.filter((c) => switches[c].on).length;
  const lastCall = runs.find((r) => r.capability === "listen" && r.status === "done" && r.made.length > 0);
  const week = runs.filter((r) => now.getTime() - r.startedAt.getTime() <= 7 * 86_400_000);
  const look = week.filter((r) => runNeedsLook(r, now)).length;
  const lately: KeyFactItem[] = [
    { label: "Last call filed", value: lastCall ? when(lastCall.startedAt) : "None lately", sub: lastCall?.space?.name ?? undefined },
    { label: "Last run", value: runs[0] ? when(runs[0].startedAt) : "None yet", sub: runs[0] ? `${partTitle(runs[0].capability, words)}, ${RESULT[runs[0].status]?.words.toLowerCase() ?? runs[0].status}` : undefined },
    { label: "This week", value: `${week.length} ${week.length === 1 ? "run" : "runs"}`, sub: look ? `${look} need a look` : "None need a look", href: "#brain-runs" },
    { label: "AI", value: ai.offWords ? "Off" : served ? "On" : "Not ready", sub: ai.offWords ? "Not connected: whoever looks after the server connects it to Foxden Admin." : served ? "Through Foxden Admin" : AI_NOT_READY },
  ];

  const headTone = { danger: { tone: "danger", words: "Stopped" }, warning: { tone: "warning", words: "Needs you" }, success: { tone: "success", words: "Working" }, neutral: { tone: "neutral", words: "Off" } } as const;
  const ctx: CardContext = { organisationId: admin.organisationId, words, reasons, moments };

  /** Runs as the log draws them, newest first: the latest few at once, the rest folded under them. */
  const runsTable = (rows: RunView[]) => (
          <Table caption="What the brain did, newest first" stack>
            <THead>
              <Tr>
                <Th>When</Th>
                <Th>Part</Th>
                <Th>Where</Th>
                <Th>How it ended</Th>
                <Th numeric>Read</Th>
                <Th>Made</Th>
                <Th>Asked</Th>
                <Th>AI</Th>
              </Tr>
            </THead>
            <TBody>
              {rows.map((r) => {
                const why = r.status === "stopped" || r.status === "failed" ? runReasonWords(r.reason, r.aiFailure, AI_FAILURE_WORDS) : null;
                return (
                  <Tr key={r.id}>
                    <Td>{when(r.startedAt)}</Td>
                    <Td>{partTitle(r.capability, words)}</Td>
                    <Td>{r.space?.name ?? "Several spaces"}</Td>
                    <Td>
                      {/* One child, so a phone's stacked row keeps the chip and its reason together. */}
                      <div>
                        <Chip size="sm" tone={RESULT[r.status]?.tone ?? "neutral"}>{RESULT[r.status]?.words ?? r.status}</Chip>
                        {why && <div className="fx-hint">{why.charAt(0).toUpperCase() + why.slice(1)}</div>}
                      </div>
                    </Td>
                    <Td numeric>{r.read.length + r.readHidden}</Td>
                    <Td>{r.made.map((m) => m.title).filter(Boolean).join(", ") || (r.made.length ? `${r.made.length} ${r.made.length === 1 ? "page" : "pages"}` : "Nothing")}</Td>
                    <Td>{r.questions.length ? <div>{r.questions.map((q, i) => <div key={i}>{questionLine(q)}</div>)}</div> : "Nothing"}</Td>
                    <Td>{r.spent.aiCalls ? `${r.spent.aiCalls} ${r.spent.aiCalls === 1 ? "call" : "calls"}, ${r.spent.inputTokens + r.spent.outputTokens} tokens` : "None"}</Td>
                  </Tr>
                );
              })}
            </TBody>
          </Table>
  );

  return (
    <>
      <section className="lib-section" aria-labelledby="brain-status">
        <Card>
          <CardHeader
            title={<span id="brain-status">{headline.title}</span>}
            aside={<Chip tone={headTone[headline.tone].tone}>{headTone[headline.tone].words}</Chip>}
            subtitle={`${onCount} of ${BRAIN_CAPABILITIES.length} parts on. It works on its own, as an agent, and each run can be undone.`}
            ruled
          />
          {problems.some((p) => p.tone === "danger") && (
            <CardBody>
              {problems
                .filter((p) => p.tone === "danger")
                .map((p) => (
                  <Alert key={p.title} tone="danger" title={p.title} action={p.action?.href && <a className="fx-link" href={p.action.href}>{p.action.label}</a>}>
                    {p.detail}
                  </Alert>
                ))}
            </CardBody>
          )}
          {problems.some((p) => p.tone === "warning") && (
            <List label="What needs you">
              {problems
                .filter((p) => p.tone === "warning")
                .map((p) => (
                  <ListItem key={`${p.title}${p.detail}`} href={p.action?.href ?? "#brain-runs"} title={p.title} sub={p.detail} attention wrap />
                ))}
            </List>
          )}
          <CardBody>
            <KeyFacts items={lately} />
          </CardBody>
        </Card>
      </section>

      <section className="lib-section" aria-labelledby="brain-parts">
        <h2 id="brain-parts">What it does</h2>
        <p className="lib-note">Each part works on its own once it is switched on. Open a part&apos;s Options only to change how it works.</p>
        <div className="lib-brain-parts">
          {await Promise.all(
            BRAIN_CAPABILITIES.map(async (capability) => {
              const s = switches[capability];
              const info = CAPABILITIES[capability];
              const status = !s.on ? OFF_WORDS["switched-off"] : info.ai === "required" && !served ? (ai.offWords ?? AI_NOT_READY) : `On. ${AI_WORDS[info.ai]} A space's managers can switch it off there.`;
              const card = await CARDS[capability]?.(ctx);
              const view = partView(capability, s);
              return (
                <section key={capability} id={`brain-${capability}`} aria-labelledby={`brain-${capability}-title`}>
                  <BrainPartForm
                    view={view}
                    extra={card?.extra}
                    extraTitle={card?.extraTitle}
                    moreForm={card?.moreForm}
                    details={
                      <>
                        <Facts items={[{ label: "What it does", value: info.what(words) }, { label: "Now", value: status }, ...optionDetails(capability)]} />
                        {card?.details}
                      </>
                    }
                  />
                </section>
              );
            }),
          )}
        </div>
      </section>

      <section id="brain-runs" className="lib-section" aria-labelledby="brain-runs-title">
        <h2 id="brain-runs-title">What it did</h2>
        {runs.length === 0 ? (
          <EmptyState title="No runs yet" hint="Each run shows here: what it read, what it made and what it asked the AI." />
        ) : (
          <>
            {runsTable(runs.slice(0, RUNS_SHOWN))}
            {runs.length > RUNS_SHOWN && <Accordion flush items={[{ value: "earlier", title: "Earlier runs", meta: String(runs.length - RUNS_SHOWN), content: runsTable(runs.slice(RUNS_SHOWN)) }]} />}
          </>
        )}
        <p className="fx-hint">Kept for 90 days. To undo a run, open one of the pages it made and use its history. Asked is each question put to the AI and what came of it.</p>
      </section>
      <section id="brain-identity" className="lib-section" aria-labelledby="brain-identity-title">
        <Card>
          <CardHeader title={<span id="brain-identity-title">Who it acts as</span>} subtitle="An agent. Every page the brain writes names it and is marked as AI." />
          <CardBody>
            <div className="lib-stack">
              {named?.active && <Person name={named.name} detail={`${named.email}, ${named.madeHere ? "made by Vulpes" : "from Foxden Admin"}`} mark={<Icon name="bot" />} />}
              {facts.identity === "none" && (
                <Alert tone="danger" size="sm" title="No agent is named, so the brain does nothing">
                  {agents.length ? "Choose one below." : "Add an agent in Foxden Admin and grant it Vulpes, then choose it here."}
                </Alert>
              )}
              {facts.identity === "suspended" && <Alert tone="danger" size="sm" title="The brain's agent is switched off, so the brain does nothing">Switch it back on, or choose another below.</Alert>}
              {facts.identity === "later" && <p className="lib-note">Vulpes makes its own agent, owned by a manager, the first time the brain needs one.</p>}
              <BrainIdentityForm agents={agents} current={named?.userId ?? null} />
            </div>
          </CardBody>
          <More
            items={[
              { label: "What the brain is", value: "The brain is work Vulpes does on its own, as an agent: it writes only where that agent may, every write is marked as AI, and each run can be undone in one action." },
              { label: "Now", value: identityWords },
              { label: "Acts as", value: "An agent of this organisation. Each page the brain writes names it, and one revert undoes a run." },
              ...(ai.offWords ? [{ label: "AI", value: ai.offWords }] : []),
            ]}
          />
        </Card>
      </section>

      <section id="brain-report" className="lib-section" aria-labelledby="brain-report-title">
        <Card>
          <CardHeader title={<span id="brain-report-title">Daily report</span>} subtitle={REPORT_WHAT} />
          {readers.length > 0 && (
            <List label="Agents that read the daily report">
              {readers.map((r) => (
                <ListItem
                  key={r.userId}
                  lead={<Icon name="bot" />}
                  title={r.name}
                  sub={r.active ? `${r.email}, chosen ${when(r.grantedAt)}` : "Switched off: it reads nothing until it is switched back on."}
                  trail={<BrainReportRemove userId={r.userId} name={r.name} />}
                  wrap
                />
              ))}
            </List>
          )}
          <CardBody>
            <div className="lib-stack">
              {readers.length === 0 && <p className="lib-note">No agent reads it yet. Every manager can, from an AI assistant connected through Foxden Admin.</p>}
              {agents.length === 0 && <p className="lib-note">{facts.admin ? "Add an agent in Foxden Admin and grant it Vulpes, then choose it here." : <>Add an agent on <a className="fx-link" href="/settings/people">People</a>, then choose it here.</>}</p>}
              <BrainReportForm agents={agents.filter((a) => !readers.some((r) => r.userId === a.id))} />
              <p className="fx-hint">{REPORT_REACH}</p>
            </div>
          </CardBody>
          <More
            items={[
              { label: "What it holds", value: "For the hours asked for: the calls filed, each by its space and a link to its page; the calls waiting and why; the runs that failed or stopped, by part and space; which parts are on; whether AI can be reached; and how many suggestions, proposed pages and follow-up drafts wait for a person." },
              { label: "What it never holds", value: "A page's title or text, a call's title or notes, a person's name or an address. A link to a page opens only for someone who can open its space." },
              { label: "Who reads it", value: "Every manager, and each agent chosen here, from an AI assistant connected through Foxden Admin. Removing an agent takes it away the next time it asks. Each choice is recorded." },
            ]}
          />
        </Card>
      </section>
    </>
  );

  /** One part's card as the form draws it: its state, its two lines, what it waits for, and its options. */
  function partView(capability: BrainCapability, s: OrgSwitch): PartView {
    const lines = PART_LINES[capability](words);
    const last = runs.find((r) => r.capability === capability);
    const base: PartView = {
      capability,
      title: partTitle(capability, words),
      space: words.space,
      tone: partTone(capability, facts),
      on: s.on,
      does: lines.does,
      who: lines.who,
      waits: partWaits(capability, facts),
      onEffect: null,
      lastRun: last ? `Last run ${when(last.startedAt)}` : null,
      cap: s.cap,
      defaultCap: CAPABILITIES[capability].defaultCap,
      widening: [],
    };
    if (capability === "listen") {
      const matched = CALL_CHOICE_LINES.matched(words);
      const make = makeSpacesLines(linkedType?.defaultVisibility ?? null, words);
      const noSpace = reasons.find((r) => r.reason === "no-client-space");
      const waitedOff = reasons.find((r) => r.reason === "switched-off");
      const names = noSpace?.fix.companies.map((c) => c.name) ?? [];
      return {
        ...base,
        onEffect: waitedOff ? `${callCount(waitedOff.count)} waited while it was off: switching on asks about ${waitedOff.count === 1 ? "it" : "them"} again.` : null,
        widening: [listen.calls === "matched" ? matched.who : null, listen.makeSpaces ? make.who : null].filter((w): w is string => !!w),
        listen: {
          calls: listen.calls,
          callLines: { shared: CALL_CHOICE_LINES.shared, matched },
          forgetAsk: listen.calls === "matched" && counts.notShared > 0 ? { title: `Forget ${callCount(counts.notShared)} not shared with everyone?`, message: "Their notes are removed from Vulpes. Lines a person added stay.", confirmLabel: "Forget them", tone: "danger" } : null,
          makeSpaces: listen.makeSpaces,
          makeLabel: `A ${words.space} for a company with none`,
          makeLines: make,
          makeEffect: noSpace && make.works ? `Now: ${callCount(noSpace.count)} ${noSpace.count === 1 ? "waits" : "wait"} for a ${words.space} for ${names.slice(0, 3).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""}. Switched on, the brain makes ${names.length === 1 ? "it" : "them"} and files the calls there.` : null,
          unmatchedSpaceId: listen.unmatchedSpaceId,
          spaces: callSpaces,
          unmatchedLines: { does: "Calls shared with everyone that match no company go to this space.", who: "Everyone who can open that space can read their notes." },
          unmatchedEffect: counts.noCompanyShared ? `Now: ${callCount(counts.noCompanyShared)} ${counts.noCompanyShared === 1 ? "waits" : "wait"} with no company. Choosing a space files ${counts.noCompanyShared === 1 ? "it" : "them"} there.` : null,
          folder: listen.folder,
          waitingDays: listen.waitingDays,
        },
      };
    }
    if (capability === "followup") return { ...base, followup: followupOptions(s.options) };
    if (capability === "garden") return { ...base, garden: gardenOptions(s.options, fresh) };
    if (capability === "page") {
      const page = pageOptions(s.options);
      const stageWho = STAGE_WHO(words);
      // Deal stage changes acts through these pages, and only where they show the stage (H12): said on both sides.
      const stageMoment = switches.moments.on && momentOptions(switches.moments.options)["fennec-stage"] ? `"${MOMENTS["fennec-stage"].name}" is waiting for this.` : null;
      return { ...base, onEffect: stageMoment, widening: page.showStage ? [stageWho] : [], page: { ...page, stageWho, stageEffect: page.showStage ? null : stageMoment } };
    }
    if (capability === "moments") {
      const options = momentOptions(s.options);
      const page = pageOptions(switches.page.options);
      // What each moment acts through, said whatever else it waits for (H12: client pages showing the stage; H14: call notes).
      const needsOf = (id: string) =>
        id === "fennec-stage" && (!switches.page.on || !page.showStage) ? momentWait({ id: "fennec-stage", waitingFor: "needs-part" }, facts, words) : id === "cape-calls" && !switches.listen.on ? momentWait({ id: "cape-calls", waitingFor: "switched-off" }, facts, words) : null;
      const rows: MomentRow[] = moments.map((m) => {
        const lines = MOMENT_LINES[m.id](words);
        const tone = momentTone(m);
        const wait = tone === "waiting" ? momentWait(m, facts, words) : null;
        return {
          id: m.id,
          name: m.name,
          does: lines.does,
          who: lines.who,
          on: options[m.id],
          tone,
          status: wait ? wait.words : !options[m.id] && !MOMENTS[m.id].needs.linked(e) ? `Switched on now, it would wait: ${MOMENTS[m.id].needs.product} is not connected to Vulpes.` : m.last ? `Last: ${m.last.words} ${when(m.last.at)}.` : "Nothing heard yet.",
          fix: wait && wait.href !== `#brain-moment-${m.id}` ? { label: "Go to it", href: wait.href } : null,
          needs: options[m.id] ? needsOf(m.id) : null,
          withdrawals: m.withdrawals.map((w) => `${w.count === 1 ? "One copy waits" : `${w.count} copies wait`}. ${w.words}`),
        };
      });
      return { ...base, widening: MOMENT_IDS.filter((m) => options[m]).map((m) => MOMENT_LINES[m](words).who), moments: rows };
    }
    return base;
  }

  /** Each option's full words, as the old screen said them beside its control. */
  function optionDetails(capability: BrainCapability): FactItem[] {
    if (capability === "listen") {
      return [
        { label: "Calls shared with the organisation", value: CALL_CHOICE_WORDS.shared(words) },
        { label: "Every call matched to a company", value: `${CALL_CHOICE_WORDS.matched(words)} Switching back later removes the notes of those calls from Vulpes; lines a person added stay.` },
        { label: `A ${words.space} for a company with none`, value: makeWords },
        { label: "Calls with no company", value: UNMATCHED_WORDS },
      ];
    }
    if (capability === "followup") {
      return [
        { label: "When a reader asks a question", value: "Its answer is drafted in the question's reply box." },
        { label: "When a reader has read every item", value: "A follow-up is drafted on the room's Activity tab when their visit ends." },
      ];
    }
    if (capability === "garden") {
      return [
        { label: "How often", value: "Each space it can open is tended once in each period, from its hour on the organisation's clock (Settings, Notifications)." },
        { label: "Check pages behind newer ones with AI", value: "A page that the pages linking to it changed after is read beside them, and a correction is written or suggested. Off, such pages are only listed." },
        { label: "Suggest links and merges for a person to accept", value: "A page with few links is offered a link to the page nearest it by meaning (with hybrid search on; no AI is asked), a file that is another format of a doc is suggested as its rendition, and two docs with one title are suggested for merging. Each is a suggestion, never made by the gardener itself, and one turned down is never suggested again." },
      ];
    }
    if (capability === "page") {
      return [
        { label: "After a call is filed", value: `The ${words.space}'s page is kept again once the call's notes are on it.` },
        { label: "After a version is sent", value: "In a room, by a pinned share, or recorded as sent another way: found within fifteen minutes." },
        { label: "Once a day", value: "Only where anything in the space changed since it was last kept. A page is kept at most every fifteen minutes, and someone who edits the space can ask on the page." },
        { label: "Show the deal's stage", value: STAGE_WORDS(words) },
      ];
    }
    if (capability === "moments") return MOMENT_IDS.map((m) => ({ label: MOMENTS[m].name, value: [MOMENTS[m].what(words), MOMENTS[m].reads(words)].filter(Boolean).join(" ") }));
    return [];
  }
}

/** A card's More: the full words, as a definition list, folded away. */
function More({ items }: { items: FactItem[] }): ReactNode {
  return <Accordion flush items={[{ value: "more", title: "More", meta: "The full details", content: <Facts items={items} /> }]} />;
}
