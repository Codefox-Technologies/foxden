import type { Metadata } from "next";
import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Alert } from "@/packages/brand/react/Notice";
import { StateMark } from "@/components/moments/StateMark";
import { ReleaseCard } from "@/components/review/ReleaseCard";
import { DecideDialog, PressButton } from "@/components/paid/AudienceActions";
import { DestinationsCard, RunsCard } from "@/components/paid/AudienceSync";
import { AudienceEditor } from "@/components/paid/AudienceEditor";
import { editorChoices } from "@/components/paid/editor-data";
import { audienceMark, unsent } from "@/components/paid/states";
import { PageHead } from "@/components/shell/PageHead";
import { isRefused } from "@/lib/access/manage";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { getAudience, runsOf, storyOf, type AudienceView } from "@/lib/paid/audiences";
import { heldLook } from "@/lib/paid/held";
import { SEND_BACK_MAX } from "@/lib/paid/release";
import { RELEASE_SAYS } from "@/lib/outward/release-words";
import { ASKS_FOR } from "@/lib/paid/words";
import { previewAudienceAction, updateAudienceAction } from "../actions";
import { acceptGuardedSizeAction, letInHeldAction, pauseAudienceAction, releaseAudienceAction, resumeAudienceAction, sendBackAudienceAction, startAudienceAction, syncNowAction } from "./actions";
import "@/components/paid/paid.css";

export const metadata: Metadata = { title: "Audience" };
export const dynamic = "force-dynamic";

const n = (v: number) => v.toLocaleString("en-GB");
const and = (xs: readonly string[]) => (xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

export default async function AudiencePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const db = getDb();
  const a = await getAudience(db, id);
  if (!a) notFound();
  const [choices, story, look, runs] = await Promise.all([editorChoices(db, a.segment.id), storyOf(db, a), heldLook(db, a.id), runsOf(db, a.id)]);
  const held = look.count;
  const manage = canManage(user) && user.kind !== "agent";
  const mark = audienceMark(a.state, a.destinations.some((d) => d.state === "failed"), manage, unsent(a.destinations));
  const readOnly = a.state === "removed";
  const dests = a.destinations.filter((d) => d.state !== "removed");
  const people = isRefused(story) ? 0 : story.willSend;
  const sends = `${n(people)} people's ${a.kind === "companies" ? "company names and domains" : "hashed email addresses"} to ${and(dests.map((d) => d.name))}`;
  const cannotUndo = "A platform keeps what it matched by its own rules: removing someone later takes them out of the audience, but cannot undo what the platform already learned.";
  const startable = dests.length > 0 && people > 0;
  const fp = a.fingerprint ?? "";
  const sentOut = a.state === "live" || a.state === "paused" || a.state === "removed";

  const decisions = headActions(a);
  return (
    <>
      <PageHead
        title={a.name}
        composition="record"
        state={<StateMark state={mark.state} label={mark.label} />}
        actions={
          readOnly ? undefined : decisions.node
        }
      />
      <div className="growth-body">
        {a.ask ? (
          <ReleaseCard
            asks={ASKS_FOR[a.ask.for ?? "start"]}
            by={{ name: a.ask.by }}
            at={a.ask.at}
            note={a.ask.note}
            release={
              manage
                ? {
                    says: RELEASE_SAYS.audience(people, a.kind === "companies", dests.map((d) => d.name), a.kind === "people" && a.sendNames && dests.some((d) => d.platform === "linkedin")),
                    release: { shape: "bare", act: releaseAudienceAction.bind(null, a.id, fp) },
                    sendBack: { shape: "form", act: sendBackAudienceAction.bind(null, a.id), fields: {} },
                    reasonMax: SEND_BACK_MAX,
                    stays: "Nothing is sent.",
                  }
                : null
            }
            waitingFor={`It would send ${sends}. A person who can manage ${HEAD.place} releases it, or sends it back.`}
          />
        ) : null}
        {a.sentBack && !a.ask ? (
          <Alert tone="warning" title={`Sent back by ${a.sentBack.by ?? "a person"}`}>
            &ldquo;{a.sentBack.reason}&rdquo;
          </Alert>
        ) : null}
        {a.differsFromReleased && a.released && !a.ask ? (
          <Alert tone="info" title="Its rules changed since they were released">
            It still sends the people matched when {a.released.by ?? "a person"} released it on <LocalTime at={a.released.at} format="date" />, less anyone who leaves. Release the new rules to follow {a.segment.name} as it is now.
          </Alert>
        ) : null}
        {a.guardedAt && a.state === "paused" ? (
          <Alert
            tone="warning"
            title="Paused: it would have sent ten times the people released"
            action={
              manage && a.guardedCount !== null ? (
                <DecideDialog
                  label={`Accept ${n(a.guardedCount)} people`}
                  title="Accept the new size"
                  sentence={`Its release counts ${n(a.guardedCount)} people from now, not ${n(a.released?.count ?? 0)}. It stays paused: Resume sends them, and the guard pauses it again only at ten times that.`}
                  submit="Accept"
                  action={acceptGuardedSizeAction.bind(null, a.id)}
                  fields={{ count: String(a.guardedCount) }}
                />
              ) : undefined
            }
          >
            {a.segment.name} matched far more people than {a.released?.by ?? "a person"} released. Nothing was added; removals still ran. Look at the segment: if it is right, accept the new size, then resume it.
          </Alert>
        ) : null}
        {held > 0 ? (
          <ReleaseCard
            id="held"
            heldBy="a tool's change"
            release={manage ? { says: RELEASE_SAYS.heldPeople(dests.map((d) => d.name)), release: { shape: "input", act: letInHeldAction.bind(null, a.id) as (input: never) => Promise<ActionState>, input: { count: look.count, digest: look.digest } }, failWords: "Not let in", sendBack: null } : null}
          >
            <p className="growth-release-says">
              {`${held === 1 ? "1 person" : `${n(held)} people`} a tool changed now ${held === 1 ? "matches" : "match"} this audience. Nobody a tool brought in is sent until a person lets them in.`}
            </p>
          </ReleaseCard>
        ) : null}
        <AudienceEditor
          audienceId={a.id}
          initial={{ name: a.name, segmentId: a.segment.id, kind: a.kind, accountIds: dests.map((d) => d.accountId), sendNames: a.sendNames }}
          segments={choices.segments}
          accounts={choices.accounts}
          platformLines={choices.platformLines}
          story={isRefused(story) ? null : story}
          readOnly={readOnly}
          stopped={a.state === "paused" || a.state === "removed" ? a.state : undefined}
          save={updateAudienceAction.bind(null, a.id)}
          preview={previewAudienceAction}
          savePrimary={!decisions.primary}
        />
        {sentOut ? (
          <div className="growth-ads-sections">
            <DestinationsCard audienceId={a.id} name={a.name} destinations={a.destinations} manage={manage && !readOnly} />
            <RunsCard runs={runs} />
          </div>
        ) : null}
      </div>
    </>
  );

  function headActions(v: AudienceView): { node: ReactNode; primary: boolean } {
    if (v.ask) return { node: null, primary: manage };
    if (v.state === "draft") {
      if (!startable) return { node: null, primary: false };
      return manage
        ? { primary: true, node: <DecideDialog primary label="Start syncing" title={`Start syncing ${v.name}`} sentence={`This sends ${sends} now, then every day as people come to match the segment or leave it. ${cannotUndo}`} submit="Start syncing" action={startAudienceAction.bind(null, v.id)} fields={{ fingerprint: fp }} /> }
        : { primary: true, node: <DecideDialog primary label="Ask to start" title="Ask to start it" sentence={`A person who can manage ${HEAD.place} looks at it and starts it, or sends it back with a reason. It would send ${sends}.`} submit="Ask to start" action={startAudienceAction.bind(null, v.id)} fields={{ fingerprint: fp }} note={{ label: "Note", hint: "Optional: why now.", required: false, name: "note" }} /> };
    }
    if (v.state === "live") {
      const pause = (
        <>
          <PressButton label="Sync now" action={syncNowAction.bind(null, v.id)} />
          <PressButton label="Pause" action={pauseAudienceAction.bind(null, v.id)} />
        </>
      );
      if (!v.differsFromReleased) return { primary: false, node: pause };
      return {
        primary: true,
        node: (
          <>
            {pause}
            {manage ? (
              <DecideDialog primary label="Release the new rules" title="Release the new rules" sentence={`From the next sync it sends ${sends}, and takes out anyone the new rules leave out. ${cannotUndo}`} submit="Release them" action={startAudienceAction.bind(null, v.id)} fields={{ fingerprint: fp }} />
            ) : (
              <DecideDialog primary label="Ask to release them" title="Ask to release the new rules" sentence={`A person who can manage ${HEAD.place} releases them, or sends them back with a reason.`} submit="Ask" action={startAudienceAction.bind(null, v.id)} fields={{ fingerprint: fp }} note={{ label: "Note", hint: "Optional.", required: false, name: "note" }} />
            )}
          </>
        ),
      };
    }
    if (v.state === "paused") {
      return manage
        ? {
            primary: true,
            node: (
              <>
                <DecideDialog primary label="Resume" title={`Resume ${v.name}`} sentence={`It syncs again now: ${sends}, then every day.`} submit="Resume" action={resumeAudienceAction.bind(null, v.id)} />
              </>
            ),
          }
        : { primary: true, node: <DecideDialog primary label="Ask to resume" title="Ask to resume it" sentence={`A person who can manage ${HEAD.place} resumes it, or sends it back with a reason.`} submit="Ask" action={resumeAudienceAction.bind(null, v.id)} note={{ label: "Note", hint: "Optional.", required: false, name: "note" }} /> };
    }
    return { node: null, primary: false };
  }
}
