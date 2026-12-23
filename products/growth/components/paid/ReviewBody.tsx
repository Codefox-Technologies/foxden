import { Icon } from "@/packages/brand/react/icons";
import { ReadOnlyNote } from "@/packages/brand/react/Notice";
import { NetworkMarks } from "@/components/moments/NetworkMarks";
import type { ReviewView } from "@/components/review/load";
import { ReviewBody } from "@/components/review/ReviewBody";
import type { Call } from "@/components/review/types";
import type { User } from "@/lib/auth/session";
import type { Db } from "@/lib/db/client";
import { getAudience, storyOf } from "@/lib/paid/audiences";
import { getConversion } from "@/lib/paid/conversions";
import { releaseConversionAction, sendBackConversionAction } from "@/app/(app)/ads/conversions/actions";
import { heldLook } from "@/lib/paid/held";
import { SEND_BACK_MAX } from "@/lib/paid/release";
import type { WaitingItem } from "@/lib/outward/types";
import { letInHeldAction, releaseAudienceAction, sendBackAudienceAction } from "@/app/(app)/ads/[id]/actions";
import { LIMITS } from "@/lib/paid/platforms/limits";
import { getAdsSettings, QUESTION_SEND_BACK_MAX } from "@/lib/paid/permission";
import { defaultQuestion } from "@/lib/paid/question";
import { RULE_WORDS } from "@/lib/paid/words";
import { companyName } from "@/lib/company/name";
import { releaseQuestionAction, sendBackQuestionAction } from "@/app/(app)/settings/privacy/ads-actions";
import { AD_CHANNEL } from "./marks";
import { NAMES_TO_LINKEDIN, RELEASE_SAYS } from "@/lib/outward/release-words";
import { HOLD_WHO } from "@/lib/outward/words";

const n = (v: number) => v.toLocaleString("en-GB");

/** Release carries the fingerprint the card was drawn with. */
export async function audienceReview(db: Db, user: User, item: WaitingItem): Promise<ReviewView | null> {
  if (item.id === "question") return questionReview(db, item);
  const held = item.id.endsWith(":held");
  const id = held ? item.id.slice(0, -5) : item.id;
  const a = await getAudience(db, id);
  if (!a) return null;
  if (!held && !a.ask) return null;
  const look = held ? await heldLook(db, id) : null;
  const count = look?.count ?? 0;
  if (held && count === 0) return null;
  const story = await storyOf(db, a);
  const dests = a.destinations.filter((d) => d.state !== "removed");
  const sendable = "error" in story ? 0 : story.willSend;
  // The names switch is in the release's fingerprint: the card says when names go too.
  const names = a.kind === "people" && a.sendNames && dests.some((d) => d.platform === "linkedin");
  const facts = (
    <>
      <li>
        <Icon name="users" size={14} />
        {item.where}
      </li>
      {dests.length ? (
        <li>
          <NetworkMarks channels={[...new Set(dests.map((d) => AD_CHANNEL[d.platform]))]} size="sm" />
          {[...new Set(dests.map((d) => LIMITS[d.platform].label))].join(" and ")}
        </li>
      ) : null}
      {names ? (
        <li>
          <Icon name="user-round" size={14} />
          {NAMES_TO_LINKEDIN}
        </li>
      ) : null}
    </>
  );
  const body = (
    <ReviewBody item={item} title={a.name} asks={held ? "wait to join" : undefined} when={held ? "As soon as you let them in" : undefined} facts={facts} thing={<div className="growth-review-held">
        {held ? (
          <p>
            <b>{count === 1 ? "1 person" : `${n(count)} people`}</b> a tool changed now {count === 1 ? "matches" : "match"} {a.segment.name} and {count === 1 ? "waits" : "wait"} for a person.
          </p>
        ) : "error" in story ? (
          <p>{story.error}</p>
        ) : (
          <p>
            <b>{n(story.willSend)}</b> of the {n(story.inSegment)} people in {a.segment.name} will be sent
            {story.notAsked || story.saidNo ? `; ${[story.notAsked ? `${n(story.notAsked)} not asked yet` : "", story.saidNo ? `${n(story.saidNo)} said no` : ""].filter(Boolean).join(", ")}` : ""}. {RULE_WORDS[story.rule].sent}
          </p>
        )}
        <a className="growth-section-link" href={`/ads/${id}`}>
          Open the audience <Icon name="arrow-right" size={14} />
        </a>
      </div>} />
  );
  if (!item.decide) return { body, decision: null, readOnly: <ReadOnlyNote title={HOLD_WHO.managers}>Nothing is sent before then.</ReadOnlyNote> };
  if (held) {
    return {
      body,
      decision: {
        confirm: RELEASE_SAYS.heldPeople(dests.map((d) => d.name)),
        blocked: null,
        release: { shape: "input", act: letInHeldAction.bind(null, id) as unknown as Extract<Call, { shape: "input" }>["act"], input: { count, digest: look?.digest ?? "" } },
        done: { words: `${count === 1 ? "1 person" : `${n(count)} people`} let in: they go at the next sync.` },
        sendBack: null,
        sendBackDone: "",
        reason: false,
      },
      readOnly: null,
    };
  }
  return {
    body,
    decision: {
      confirm: RELEASE_SAYS.audience(sendable, a.kind === "companies", dests.map((d) => d.name), names),
      blocked: a.fingerprint !== a.ask?.fingerprint ? "It changed since it was asked for: open it and look again." : null,
      release: { shape: "bare", act: releaseAudienceAction.bind(null, id, a.fingerprint ?? "") as unknown as Extract<Call, { shape: "bare" }>["act"] },
      done: { words: "Released. It syncs now." },
      sendBack: { shape: "form", act: sendBackAudienceAction.bind(null, id) as unknown as Extract<Call, { shape: "form" }>["act"], fields: {} },
      sendBackDone: `Sent back to ${item.askedBy?.name ?? "the agent"}, with your reason.`,
      reason: true,
      reasonMax: SEND_BACK_MAX,
    },
    readOnly: null,
  };
}

/** Release carries the fingerprint the card was drawn with. */
export async function conversionReview(db: Db, _user: User, item: WaitingItem): Promise<ReviewView | null> {
  const v = await getConversion(db, item.id);
  if (!v?.ask) return null;
  const dests = v.destinations.filter((d) => !d.removed);
  const body = (
    <ReviewBody item={item} title={v.name} when="As soon as you release it" facts={<>
        <li>
          <Icon name="badge-check" size={14} />
          {v.sourceWords}. {v.value.words}.
        </li>
        {dests.length ? (
          <li>
            <NetworkMarks channels={[...new Set(dests.map((d) => AD_CHANNEL[d.platform]))]} size="sm" />
            {dests.map((d) => `${d.name} (${d.targetName})`).join(", ")}
          </li>
        ) : null}</>} thing={<><p>Each event goes to a platform only when the person clicked one of its ads, or where it matches by address and your rule on Settings, Privacy allows them.</p>
        <a className="growth-section-link" href={`/ads/conversions/${v.id}`}>
          Open the conversion <Icon name="arrow-right" size={14} />
        </a></>} />
  );
  if (!item.decide) return { body, decision: null, readOnly: <ReadOnlyNote title={HOLD_WHO.managers}>Nothing is sent before then.</ReadOnlyNote> };
  return {
    body,
    decision: {
      confirm: RELEASE_SAYS.conversion(v.ask.for, v.sourceWords, dests.map((d) => `${d.name} on ${LIMITS[d.platform].label}`), v.ask.count ?? 0),
      blocked: v.fingerprint !== v.ask.fingerprint ? "It changed since it was asked for: open it and look again." : null,
      release: { shape: "bare", act: releaseConversionAction.bind(null, v.id, v.fingerprint ?? "") as unknown as Extract<Call, { shape: "bare" }>["act"] },
      done: { words: "Released. It sends now." },
      sendBack: { shape: "form", act: sendBackConversionAction.bind(null, v.id) as unknown as Extract<Call, { shape: "form" }>["act"], fields: {} },
      sendBackDone: `Sent back to ${item.askedBy?.name ?? "the agent"}, with your reason.`,
      reason: true,
      reasonMax: SEND_BACK_MAX,
    },
    readOnly: null,
  };
}

async function questionReview(db: Db, item: WaitingItem): Promise<ReviewView | null> {
  const s = await getAdsSettings(db);
  if (!s.questionAsked) return null;
  const asked = s.questionAsked.words ?? defaultQuestion(await companyName(db));
  const body = (
    <ReviewBody item={item} title="The ads question" asks="asks to change the words" when="As soon as you release them" facts={<>
        <li>
          <Icon name="file-text" size={14} />
          {item.where}
        </li></>} thing={<><p>
          <b>Now:</b> &ldquo;{s.question.words}&rdquo;
        </p>
        <p>
          <b>Asked:</b> &ldquo;{asked}&rdquo;
        </p></>} />
  );
  if (!item.decide) return { body, decision: null, readOnly: <ReadOnlyNote title={HOLD_WHO.managers}>The words stay as they are until then.</ReadOnlyNote> };
  return {
    body,
    decision: {
      confirm: RELEASE_SAYS.adsQuestion,
      blocked: null,
      release: { shape: "bare", act: releaseQuestionAction.bind(null, s.questionAsked.fingerprint) as unknown as Extract<Call, { shape: "bare" }>["act"] },
      done: { words: "Released: the new words are shown from now." },
      sendBack: { shape: "form", act: sendBackQuestionAction as unknown as Extract<Call, { shape: "form" }>["act"], fields: { fingerprint: s.questionAsked.fingerprint } },
      sendBackDone: `Sent back to ${item.askedBy?.name ?? "the assistant"}, with your reason.`,
      reason: true,
      reasonMax: QUESTION_SEND_BACK_MAX,
    },
    readOnly: null,
  };
}
