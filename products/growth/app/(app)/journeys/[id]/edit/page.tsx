import type { Metadata } from "next";
import { eq, inArray } from "drizzle-orm";
import { notFound, redirect } from "next/navigation";
import { Alert } from "@/packages/brand/react/Notice";
import { JourneyControls } from "@/components/journeys/JourneyControls";
import { JourneyEditor } from "@/components/journeys/JourneyEditor";
import { builderChoices, segmentChoices } from "@/lib/audience/segments";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { destinations, forms, segments, topics, users } from "@/lib/db/schema";
import { designContext, personValues } from "@/lib/design/context";
import { renderDocument } from "@/lib/design/render";
import { mailConfigured } from "@/lib/email/transport";
import { frequencyCap } from "@/lib/campaigns/cap";
import { checkJourney } from "@/lib/journeys/check";
import { linked } from "@/lib/fennec/state";
import { stageLookup, stageNameRows } from "@/lib/journeys/stages";
import { topicsOffOnly } from "@/lib/journeys/topics-rule";
import { mayReadRevenue } from "@/lib/revenue/revenue";
import { emailSteps, lanesOf, withLanes, type JourneyDefinition } from "@/lib/journeys/definition";
import { stripDocuments } from "@/lib/journeys/edit";
import { journeyWithVersions, namesFor, workingVersion } from "@/lib/journeys/journeys";
import { journeyStanding } from "@/lib/journeys/standing";
import { journeyResults } from "@/lib/journeys/results";
import { numbersOf } from "@/components/journeys/canvas-nodes";
import { HEAD } from "@/lib/brand/head";
import { listSenders } from "@/lib/mail/senders";
import { archiveJourneyAction, duplicateJourneyAction, pauseJourneyAction, resumeJourneyAction, discardJourneyDraftAction, draftJourneyStudioAction, publishJourneyAction, saveJourneyAction, sendJourneyTestAction, startJourneyAction, useJourneyDraftAction } from "../../actions";
import { pickAction } from "../../../studio/actions";
import { aiReady } from "@/lib/ai/client";
import { emptyJourneyEmails } from "@/lib/studio/journey-place";
import { adminSighting } from "@/lib/studio/material/screen-presence";
import { getStudioSettings, materialOn, sourceStates } from "@/lib/studio/settings";
import { scoringChoices } from "@/lib/scoring/lists";
import { callOutcomesSeen, suiteTriggerLinks } from "@/lib/journeys/suite-links";

const TAB_OF = { calls: "call", meetings: "meeting", pages: "page" } as const;

export const metadata: Metadata = { title: "Edit journey" };
export const dynamic = "force-dynamic";

/**
 * A journey's editor: its draft (or, for a started journey with none, its live version, which becomes a draft on the
 * first save), the choices its pickers offer, each saved email drawn as a reader would get it, and what the server checks
 * before it starts. The emails' designs stay here: the editor sends the path and each email's words, never a design.
 */
export default async function EditJourneyPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const db = getDb();
  const j = await journeyWithVersions(db, id);
  if (!j) notFound();
  if (j.journey.state === "archived") redirect(`/journeys/${id}`);
  const version = workingVersion(j)!;
  const def = version.definition;
  const [choices, segs, allTopics, allForms, allSegments, senders, design, check, members, hooks, cap] = await Promise.all([
    builderChoices(db, user),
    segmentChoices(db),
    db.select({ id: topics.id, name: topics.name }).from(topics),
    db.select({ id: forms.id, name: forms.name }).from(forms),
    db.select({ id: segments.id, name: segments.name }).from(segments),
    listSenders(db),
    designContext(db),
    checkJourney(db, j, user, new Date(), { viewer: user }),
    db.select({ id: users.id, name: users.name, email: users.email, kind: users.kind }).from(users).orderBy(users.name),
    db.select({ id: destinations.id, name: destinations.name, hint: destinations.addressHint, state: destinations.state }).from(destinations).where(eq(destinations.kind, "webhook")).orderBy(destinations.name),
    frequencyCap(db),
  ]);
  const look = { ...design, values: personValues(user, design.company.name) };
  const previews = Object.fromEntries(emailSteps(def).map((e) => [e.id, renderDocument(e.document, look).html]));
  const sent = stripDocuments(def, new Set(emailSteps(def).map((e) => e.id))) as JourneyDefinition;
  const withPreheaders = withPreheader(sent, def);
  const scoring = await scoringChoices(db);
  const refs = { ...Object.fromEntries([...allTopics, ...allForms, ...allSegments, ...members, ...hooks, ...scoring.lists.sequences].map((r) => [r.id, r.name])), ...Object.fromEntries(stageLookup(await stageNameRows(db))) };
  const manage = user.kind !== "agent" && canManage(user);
  const started = j.journey.startedAt !== null;
  const waiting = j.draft?.state === "waiting";
  const standing = !started && j.draft?.sentBackAt ? await journeyStanding(db, j) : null;
  // What each step of the live version did, drawn on the steps a change keeps.
  const results = started && j.live ? await journeyResults(db, id, await namesFor(db, j.live.definition)) : null;
  // Studio-2 (DESIGN 4.7): the emails with nothing in them, drafted in one go while the studio would draft.
  const empty = (await aiReady("best")) ? await emptyJourneyEmails(db, id) : [];
  const reachable = empty.length && materialOn() ? sourceStates(await getStudioSettings(db)).filter((s) => s.connected && s.on) : [];
  const inbox = adminSighting()?.inbox;

  return (
    <JourneyEditor
      // A draft used from the empty emails' drawer changes the journey under the editor: it opens again on the new draft.
      key={`${version.id}:${version.revision}`}
      emptyEmails={empty.length ? { journeyId: id, emails: empty, write: draftJourneyStudioAction, use: useJourneyDraftAction, tabs: reachable.map((s) => TAB_OF[s.source]), pick: pickAction, ...(inbox ? { inbox } : {}) } : undefined}
      notices={
        waiting ? (
          <Alert tone="warning" title="This waits for a person">
            It was asked for through a tool and waits for a person who can manage {HEAD.place}. A change you save sends the ask back to draft: what a person releases is what was asked.
          </Alert>
        ) : !started && j.draft?.sentBackAt ? (
          <Alert tone="info" title={`Sent back by ${standing?.sentBackByName ?? "a person no longer here"}`}>
            <span className="growth-sent-back">{j.draft.sentBackReason}</span>
          </Alert>
        ) : undefined
      }
      controls={started ? undefined : <JourneyControls id={id} name={j.journey.name} state={j.journey.state} selfPaused={false} started={false} manage={manage} pause={pauseJourneyAction} resume={resumeJourneyAction} archive={archiveJourneyAction} duplicate={duplicateJourneyAction} size="sm" />}
      numbers={results && !("error" in results) ? numbersOf(results.steps) : null}
      id={id}
      initial={{ name: j.journey.name, description: j.journey.description ?? "", definition: withPreheaders, revision: version.revision }}
      started={started}
      waiting={waiting}
      hasDraft={j.draft !== null}
      manage={manage}
      lists={{
        topics: choices.topics,
        forms: choices.forms,
        segments: segs.map((s) => ({ id: s.id, name: s.name })),
        fennec: linked() ? { deals: await mayReadRevenue(db, user), stages: choices.stages.stages, leadStages: choices.stages.leadStages } : null,
        emails: [],
        tags: choices.tags,
        senders: senders.filter((s) => !s.archivedAt).map((s) => ({ id: s.id, label: `${s.name}, ${s.email}` })),
        members: members.map((m) => ({ id: m.id, name: m.name, email: m.email, agent: m.kind === "agent" })),
        attributeKeys: design.attributeKeys,
        destinations: hooks.map((d) => ({ id: d.id, name: d.name, host: d.hint.split(",")[0]!.trim(), on: d.state !== "off" })),
        topicsOffOnly: await topicsOffOnly(db),
        customerTopicIds: (await db.select({ id: topics.id }).from(topics).where(inArray(topics.audienceRule, ["customers", "not_unsubscribed"]))).map((t) => t.id),
        scoring,
        suite: { links: suiteTriggerLinks(), callOutcomes: await callOutcomesSeen(db) },
        frequencyCap: cap ?`${cap.emails} ${cap.emails === 1 ? "email" : "emails"} in ${cap.days} ${cap.days === 1 ? "day" : "days"}` : null,
      }}
      refs={refs}
      previews={previews}
      check={{ blocking: check.blocking, advice: check.advice, cohort: check.cohort, changes: check.changes, effects: check.screenEffects, languages: check.languages, positions: check.positions, fingerprint: check.fingerprint }}
      mailOn={await mailConfigured()}
      save={saveJourneyAction}
      sendTest={sendJourneyTestAction}
      start={startJourneyAction.bind(null, id)}
      publish={publishJourneyAction.bind(null, id)}
      discard={discardJourneyDraftAction}
    />
  );
}

/** Each email's preview line, which lives in its design, carried as the step's own field so the inspector can change it. */
function withPreheader(sent: JourneyDefinition, def: JourneyDefinition): JourneyDefinition {
  const lines = new Map(emailSteps(def).map((e) => [e.id, e.document.settings.preheader ?? ""]));
  const walk = (steps: JourneyDefinition["steps"]): JourneyDefinition["steps"] =>
    steps.map((s) => (s.kind === "email" ? ({ ...s, preheader: lines.get(s.id) ?? "" } as typeof s) : withLanes(s, lanesOf(s).map(([, lane]) => walk(lane)))));
  return { ...sent, steps: walk(sent.steps) };
}
