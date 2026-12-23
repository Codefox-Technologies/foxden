import { emailDocument, pageDocument } from "./documents";
import { pageView } from "@/lib/pages/pages";
import { designContext } from "@/lib/design/context";
import type { ReactNode } from "react";
import { archiveLine } from "@/lib/emails/archive-words";
import { Icon } from "@/packages/brand/react/icons";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { ReadOnlyNote } from "@/packages/brand/react/Notice";
import { PreviewFrame } from "@/packages/brand/react/PreviewFrame";
import { NetworkMarks, type Channel } from "@/components/moments/NetworkMarks";
import { PostPreview } from "@/components/social/PostPreview";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { HEAD } from "@/lib/brand/head";
import { audienceSplit, blockedSentence as campaignBlocked, checkCampaign, viewCampaign } from "@/lib/campaigns/campaigns";
import { spreadWords } from "@/lib/mail/words";
import { campaignFingerprint } from "@/lib/campaigns/fingerprint";
import { testSentence } from "@/lib/campaigns/subject-test";
import { audienceWords, CAMPAIGN_LIMITS, reachWords } from "@/lib/campaigns/words";
import { companyName } from "@/lib/company/name";
import type { Db } from "@/lib/db/client";
import { getForm } from "@/lib/forms/forms";
import { formChangeFingerprint, openFormChange, PART_WORDS, partText, PUBLIC_FORM_PARTS, SEND_BACK_MAX as FORM_SEND_BACK_MAX, type PublicFormPart } from "@/lib/forms/held-changes";
import { confirmationProblem, formAskFingerprint } from "@/lib/forms/switched-off";
import { listTopics } from "@/lib/audience/topics";
import { blockedSentence as journeyBlocked, checkJourney } from "@/lib/journeys/check";
import { journeyWithVersions, namesFor } from "@/lib/journeys/journeys";
import { listJourneyPeople } from "@/lib/journeys/people";
import { REASON_MAX as JOURNEY_REASON_MAX } from "@/lib/journeys/release";
import { STEP_KINDS } from "@/lib/journeys/kinds";
import { conditionWords, JOURNEY_COPY, triggerWords, waitWords } from "@/lib/journeys/words";
import { StepText } from "@/components/journeys/StepText";
import type { WaitingItem } from "@/lib/outward/types";
import { getShortLink, LINK_LIMITS } from "@/lib/pages/links";
import { firstFix } from "@/lib/pages/document";
import { checkPageNow } from "@/lib/pages/findings";
import { SEND_BACK_MAX as PAGE_SEND_BACK_MAX } from "@/lib/pages/publish";
import { latestPageTest } from "@/lib/pages/tests";
import { PAGE_REFUSE, PAGE_TEST_WORDS } from "@/lib/pages/words";
import { NETWORKS } from "@/lib/social/networks";
import type { Rendition } from "@/lib/social/networks/types";
import { askedWhere, askPrint, checkPost, decides, getPost } from "@/lib/social/posts";
import { queueOffer } from "@/lib/social/queue";
import { noteCounts } from "@/lib/social/notes";
import { POST_LIMITS } from "@/lib/social/words";
import { releaseWaitingInPlaceAction, sendBackInPlaceAction } from "@/app/(app)/campaigns/actions";
import { releaseFormChangeAction, sendBackFormChangeAction, sendBackNewFormAction, turnOnFormAction } from "@/app/(app)/forms/actions";
import { leaveOutHeldAction, letInHeldAction, releaseJourneyInPlaceAction, sendBackJourneyAction } from "@/app/(app)/journeys/actions";
import { answerLinkAskAction } from "@/app/(app)/links/actions";
import { publishAskedAction, sendBackPageAction } from "@/app/(app)/pages/actions";
import { releaseWaitingPostAction, sendBackPostAction } from "@/app/(app)/posts/[id]/actions";
import { areaReview } from "./areas";
import { pagesDepthReview } from "./areas/pages";
import { PostTabs } from "./PostTabs";
import { ReviewBody, ReviewParts, VisitorPreview } from "./ReviewBody";
import type { Call, Decision } from "./types";
import { RELEASE_SAYS } from "@/lib/outward/release-words";
import { HOLD_WHO } from "@/lib/outward/words";

/**
 * How to decide it: the item's own server actions, bound to what this read drew (its fingerprint, its
 * version).
 */
export interface ReviewView {
  body: ReactNode;
  decision: Decision | null;
  readOnly: ReactNode | null;
}

const form = (act: (prev: never, form: FormData) => Promise<unknown>, fields: Record<string, string> = {}): Call => ({ shape: "form", act: act as unknown as Extract<Call, { shape: "form" }>["act"], fields });
const bare = (act: () => Promise<unknown>): Call => ({ shape: "bare", act: act as Extract<Call, { shape: "bare" }>["act"] });
const input = (act: (input: never) => Promise<unknown>, value: Record<string, unknown>): Call => ({ shape: "input", act: act as Extract<Call, { shape: "input" }>["act"], input: value });

export async function loadReview(db: Db, user: User, item: WaitingItem): Promise<ReviewView | null> {
  switch (item.kind) {
    case "campaign":
      return campaignReview(db, user, item);
    case "post":
      return postReview(db, user, item);
    case "form":
      return formReview(db, user, item);
    case "journey":
      return item.heldBy ? heldReview(db, item) : journeyReview(db, user, item);
    case "page":
      return item.id.endsWith(":test") || item.id.startsWith("menu:") ? pagesDepthReview(db, user, item) : pageReview(db, item);
    case "short_link":
      return linkReview(db, item);
    default:
      return areaReview(db, user, item);
  }
}

const managerNote = (words: string) => <ReadOnlyNote title={words}>They release it, or send it back with a reason. Nothing goes before then.</ReadOnlyNote>;

export function subjectTestWords(t: { subject: string; sharePercent: number; waitMinutes: number; pick: "auto" | "manual" }): string {
  const wait = t.waitMinutes % 60 === 0 ? `${t.waitMinutes / 60} hour${t.waitMinutes === 60 ? "" : "s"}` : `${t.waitMinutes} minutes`;
  return `Tested against "${t.subject}": ${t.sharePercent}% of the audience first, split between the two; after ${wait} the better one goes to the rest, ${t.pick === "auto" ? "picked by who clicked" : "picked by a person"}.`;
}

async function campaignReview(db: Db, user: User, item: WaitingItem): Promise<ReviewView | null> {
  const c = await viewCampaign(db, item.id);
  if (!c || c.state !== "waiting") return null;
  const manage = canManage(user);
  const live = await audienceSplit(db, c);
  const check = await checkCampaign(db, c, user);
  // A test's winner goes to the rest as part of this release: the drawer says so.
  const tested = "error" in live ? null : testSentence(c.subjectTest, reachWords(check.reach, live.receive).count);
  const archived = await archiveLine(db, c);
  // A new domain's slow start: the days the send spreads over.
  const slow = check.spread ? spreadWords(check.spread) : null;
  const reached = "error" in live ? null : reachWords(check.reach, live.receive);
  const summary = "error" in live ? live.error : `${reached!.who} will receive it: ${audienceWords(c)}.${reached!.rest}${tested ? ` ${tested}` : ""}${archived ? ` ${archived}` : ""}${slow ? ` ${slow}` : ""}`;
  const blocked = campaignBlocked(check);
  const seen = await campaignFingerprint(db, c);
  const { ctx, html } = emailDocument(await designContext(db), c, user);
  const thing = (
    <div className="growth-review-email">
      <div className="growth-review-envelope">
        <span className="growth-review-from">
          <b>{c.senderName ?? ctx.company.name}</b>
          {c.senderEmail ? <span>{c.senderEmail}</span> : null}
        </span>
        <b className="growth-review-subject">{c.subject || "No subject yet"}</b>
        {c.subjectTest ? (
          // The release is bound to the test too (`campaignFingerprint` reads subjectTest), so the card says it.
          <span className="growth-review-pre">{subjectTestWords(c.subjectTest)}</span>
        ) : null}
        {c.document.settings.preheader ? <span className="growth-review-pre">{c.document.settings.preheader}</span> : null}
      </div>
      <PreviewFrame html={html} title={`${c.name}, as a reader will get it`} scale={0.9} height={560} eager />
    </div>
  );
  return {
    body: (
      <ReviewBody
        item={item}
        // Said once: above Release for a person who may release it, here for one who may not.
        facts={
          manage ? false : (
            <li>
              <Icon name="users" size={14} />
              {summary}
            </li>
          )
        }
        thing={thing}
      />
    ),
    decision: manage
      ? {
          confirm: RELEASE_SAYS.campaign(summary, Boolean(c.askedFor)),
          blocked,
          release: form(releaseWaitingInPlaceAction.bind(null, item.id, seen), { when: "asked" }),
          done: c.askedFor ? { words: "Released. It sends", at: c.askedFor.toISOString() } : { words: "Released. It starts sending now." },
          sendBack: form(sendBackInPlaceAction.bind(null, item.id)),
          sendBackDone: `Sent back to ${item.askedBy?.name ?? "the agent"}, with your reason.`,
          reason: true,
          reasonMax: CAMPAIGN_LIMITS.reason,
          when: { kind: "campaign", askedFor: c.askedFor?.toISOString() ?? null, reach: summary, cannotCallBack: "Mail that goes cannot be called back." },
        }
      : null,
    readOnly: manage ? null : managerNote(HOLD_WHO.managers),
  };
}

async function postReview(db: Db, user: User, item: WaitingItem): Promise<ReviewView | null> {
  const post = await getPost(db, user, item.id);
  if (!post || post.state !== "waiting") return null;
  const decider = decides(user, post);
  const where = askedWhere(post);
  const frozen = (post.frozen ?? null) as Record<string, Rendition> | null;
  const current = checkPost(post).targets;
  // The video's cover as the ask froze it: the person releases what they are shown.
  const pictures = new Map<string, string | null>([...post.media.map((m) => [m.imageId, m.name ? `/api/public/images/${m.name}` : null] as const), ...Object.entries(post.covers)]);
  const shown = (frozen ? post.accounts.map((a) => ({ account: a, rendition: frozen[a.id] })) : current.map((x) => ({ account: x.account, rendition: x.rendered.rendition }))).filter(
    (x): x is { account: (typeof post.accounts)[number]; rendition: Rendition } => Boolean(x.rendition),
  );
  const nets = [...new Set(post.accounts.map((a) => a.network))] as Channel[];
  const version = post.askedVersion ?? post.version;
  const asked = askPrint(post);
  const deciderWords = post.ownerId ? (post.ownerName ?? "its owner") : `a person who can manage ${HEAD.place}`;
  // An ask made by Add to queue names its time; once that passed, released now it takes the next free
  // posting time, which is named here and bound to the release (refused if it changes before the press).
  const passed = post.inQueue && (!post.askedFor || post.askedFor.getTime() - Date.now() <= 60_000);
  const offer = passed ? await queueOffer(db, post) : null;
  const requeue = offer && "at" in offer ? offer.at : null;
  const goesAt = requeue ?? post.askedFor?.toISOString() ?? null;
  const noteCount = (await noteCounts(db, [post.id])).get(post.id) ?? 0;
  return {
    body: (
      <ReviewBody
        item={item}
        facts={
          <>
            <li>
              <NetworkMarks channels={nets} size="sm" />
              {where}
            </li>
            {post.repeat ? <li>{`Repeat ${post.repeat.index} of ${post.repeat.times}`}</li> : null}
            {noteCount ? (
              <li>
                <a className="growth-section-link" href={`/posts/${post.id}#notes`}>{noteCount === 1 ? "1 note" : `${noteCount} notes`} for the team</a>
              </li>
            ) : null}
            {post.inQueue ? (
              <li>
                {requeue ? (
                  <>
                    Asked for the next free posting time, <LocalTime at={post.askedFor ?? post.askedAt ?? new Date()} format="datetime" />, which has passed; released now it goes at <LocalTime at={requeue} format="datetime" />
                  </>
                ) : post.askedFor ? (
                  <>
                    Asked for the next free posting time: <LocalTime at={post.askedFor} format="datetime" />
                  </>
                ) : null}
              </li>
            ) : null}
          </>
        }
        thing={<PostTabs tabs={shown.map(({ account, rendition }) => ({ key: account.id, network: account.network, label: `${NETWORKS[account.network].label}${shown.filter((s) => s.account.network === account.network).length > 1 ? `, ${account.handle}` : ""}`, node: <PostPreview rendition={rendition} account={account} pictureSrc={(id) => pictures.get(id) ?? null} comment={rendition.comment ?? null} /> }))} />}
      />
    ),
    decision: decider
      ? {
          confirm: RELEASE_SAYS.post(where, requeue ? "at the next free posting time named above" : post.askedFor ? "at its time" : "now"),
          blocked: null,
          release: input(releaseWaitingPostAction.bind(null, item.id), { asAsked: true, version, asked, ...(requeue ? { atShown: requeue } : {}) }),
          done: goesAt ? { words: "Released. It posts", at: goesAt } : { words: "Released. It is publishing now." },
          sendBack: input(sendBackPostAction.bind(null, item.id), { version, asked }),
          sendBackDone: `Sent back to ${item.askedBy?.name ?? "the asker"}, with your reason.`,
          reason: true,
          reasonMax: POST_LIMITS.reason,
          when: { kind: "post", askedFor: goesAt, reach: `This goes to ${where}.`, cannotCallBack: "Once people have seen a post it cannot be called back." },
        }
      : null,
    readOnly: decider ? null : <ReadOnlyNote title={`Waiting for ${deciderWords}`}>Only they release it, or send it back.</ReadOnlyNote>,
  };
}

/**
 * Every part a form's release is bound to: both fingerprints read `PUBLIC_FORM_PARTS`
 * (`formAskFingerprint`, `formChangeFingerprint`), so a card built from this list cannot miss one. The
 * changed parts come first.
 */
export function formPartRows(f: Record<PublicFormPart, unknown>, changed: ReadonlyMap<PublicFormPart, unknown>, names: ReadonlyMap<string, string>): Array<{ part: PublicFormPart; label: string; was: string | null; now: string }> {
  const rows = PUBLIC_FORM_PARTS.map((part) =>
    changed.has(part) ? { part, label: PART_WORDS[part], was: partText(part, f[part], names), now: partText(part, changed.get(part), names) } : { part, label: PART_WORDS[part], was: null, now: partText(part, f[part], names) },
  );
  return [...rows.filter((r) => r.was !== null), ...rows.filter((r) => r.was === null)];
}

const FORM_GROUPS: ReadonlyArray<{ title: string; parts: readonly PublicFormPart[] }> = [
  { title: "What it says", parts: ["title", "intro", "buttonLabel", "consentWording"] },
  { title: "What people join", parts: ["topicIds", "topicMode", "confirm"] },
  { title: "What it asks", parts: ["fields", "askTick", "asksAds", "newAtOnce"] },
  { title: "After they sign up", parts: ["afterKind", "afterMessage", "afterUrl"] },
  { title: "Where it may be embedded", parts: ["allowedOrigins"] },
];
/**
 * The list beside the preview does not say these twice, save an empty one, which the preview cannot
 * show.
 */
export const DRAWN_IN_PREVIEW = FORM_GROUPS[0]!.parts;

/** What changes comes first, then the rest; a part no group names still shows, last. */
export function formGroups(rows: ReturnType<typeof formPartRows>, drawn: readonly PublicFormPart[] = []): Array<{ title: string; rows: typeof rows }> {
  const left = rows.filter((r) => r.was === null && !(drawn.includes(r.part) && r.now !== "(none)"));
  const named = new Set(FORM_GROUPS.flatMap((g) => g.parts));
  return [
    { title: "What changes", rows: rows.filter((r) => r.was !== null) },
    ...FORM_GROUPS.map((g) => ({ title: g.title, rows: left.filter((r) => g.parts.includes(r.part)) })),
    { title: "Also", rows: left.filter((r) => !named.has(r.part)) },
  ].filter((g) => g.rows.length > 0);
}

async function formReview(db: Db, user: User, item: WaitingItem): Promise<ReviewView | null> {
  const f = await getForm(db, item.id);
  if (!f) return null;
  const decide = user.kind !== "agent";
  const [topics, company] = await Promise.all([listTopics(db), companyName(db)]);
  const names = new Map(topics.map((t) => [t.id, t.name]));
  const held = await openFormChange(db, f.id);
  if (held) {
    const change = held.change as Record<string, unknown>;
    const rows = formPartRows(f, new Map((held.fields as PublicFormPart[]).map((part) => [part, change[part]])), names);
    return {
      body: <ReviewBody item={item} thing={<ReviewParts groups={formGroups(rows)} />} />,
      decision: decide
        ? {
            confirm: RELEASE_SAYS.formChange,
            blocked: null,
            release: bare(releaseFormChangeAction.bind(null, f.id, held.id, formChangeFingerprint(held, f))),
            done: { words: "Released. Visitors read it now." },
            sendBack: form(sendBackFormChangeAction.bind(null, f.id, held.id)),
            sendBackDone: "Sent back. The form stays as it is.",
            reason: true,
            reasonMax: FORM_SEND_BACK_MAX,
          }
        : null,
      readOnly: null,
    };
  }
  if (!f.switchedOffAt || !f.askedAt) return null;
  const fp = formAskFingerprint(f);
  const live = topics.filter((t) => f.topicIds.includes(t.id));
  return {
    body: (
      <ReviewBody
        item={item}
        thing={
          <VisitorPreview title={f.title}>
            <p className="growth-review-form-company">{company}</p>
            <h4>{f.title}</h4>
            {f.intro ? <p>{f.intro}</p> : null}
            <span className="growth-review-form-field">
              <span>Email address</span>
              <i />
            </span>
            {f.fields.map((x) => (
              <span key={`${x.field}:${x.key ?? ""}`} className="growth-review-form-field">
                <span>{x.label}</span>
                <i />
              </span>
            ))}
            {f.topicMode === "choose" && live.length > 1 ? <p className="growth-review-form-topics">{live.map((t) => t.name).join(", ")}</p> : null}
            <p className="growth-review-form-consent">{f.consentWording}</p>
            <span className="growth-review-form-button">{f.buttonLabel}</span>
          </VisitorPreview>
        }
        extra={<ReviewParts groups={formGroups(formPartRows(f, new Map(), names), DRAWN_IN_PREVIEW)} />}
      />
    ),
    decision: decide
      ? {
          confirm: RELEASE_SAYS.formOn,
          blocked: f.confirm ? await confirmationProblem(db) : null,
          release: bare(turnOnFormAction.bind(null, f.id, fp)),
          done: { words: "Turned on. The form takes sign-ups." },
          sendBack: form(sendBackNewFormAction.bind(null, f.id, fp)),
          sendBackDone: "Sent back. It stays switched off.",
          reason: true,
          reasonMax: FORM_SEND_BACK_MAX,
        }
      : null,
    readOnly: null,
  };
}

async function journeyReview(db: Db, user: User, item: WaitingItem): Promise<ReviewView | null> {
  const j = await journeyWithVersions(db, item.id);
  if (!j || j.draft?.state !== "waiting") return null;
  const manage = user.kind !== "agent" && canManage(user);
  const check = await checkJourney(db, j, user, new Date(), { viewer: user });
  if (!check) return null;
  const def = j.draft.definition;
  const names = await namesFor(db, def);
  const kind = j.draft.askKind ?? (j.journey.startedAt ? "publish" : "start");
  const fields: Record<string, string> = { fingerprint: check.fingerprint, move: "true" };
  if (check.cohort !== null) fields.entrants = String(check.cohort);
  return {
    body: (
      <ReviewBody
        item={item}
        thing={
          <ol className="growth-review-flow">
            <li className="growth-review-flow-trigger">
              <Icon name="play" size={14} />
              <span>
                <b>When</b> {triggerWords(def.trigger, names)}
              </span>
            </li>
            {def.steps.map((s) => (
              <li key={s.id} data-kind={s.kind}>
                <Icon name={s.kind === "email" ? "mail" : s.kind === "wait" ? "clock" : s.kind === "branch" ? "git-branch" : s.kind === "end" ? "check" : STEP_KINDS[s.kind].icon} size={14} />
                <span>{s.kind === "email" ? <><b>{s.label}</b> {s.subject ? `“${s.subject}”` : ""}</> : s.kind === "wait" ? waitWords(s, names) : s.kind === "branch" ? <><b>{s.label}</b> {conditionWords(s.condition, names)}</> : <StepText step={s} names={names} />}</span>
              </li>
            ))}
          </ol>
        }
      />
    ),
    decision: manage
      ? {
          confirm: RELEASE_SAYS.journey({ cohort: check.cohort, positions: check.positions, changes: check.changes.length, effects: check.screenEffects }),
          blocked: journeyBlocked(check.blocking),
          release: form(releaseJourneyInPlaceAction.bind(null, item.id), fields),
          done: { words: kind === "start" ? "Released. The journey has started." : "Released. The change is live." },
          sendBack: form(sendBackJourneyAction.bind(null, item.id)),
          sendBackDone: "Sent back to draft, with your reason.",
          reason: true,
          reasonMax: JOURNEY_REASON_MAX,
        }
      : null,
    readOnly: manage ? null : managerNote(JOURNEY_COPY.waitingForManager),
  };
}

async function heldReview(db: Db, item: WaitingItem): Promise<ReviewView | null> {
  const id = item.id.replace(/:held$/, "");
  const n = item.count ?? 0;
  const { rows } = await listJourneyPeople(db, { journeyId: id, state: "held", limit: 6 });
  const shown = rows.slice(0, 5).map((r) => r.name ?? r.email ?? "A contact");
  const some = n === 1 ? "1 person" : `${n.toLocaleString("en-GB")} people`;
  return {
    body: (
      <ReviewBody
        item={item}
        thing={
          <div className="growth-review-held">
            <p>
              <b>{some}</b> {n === 1 ? "waits" : "wait"} to enter {item.title}.
            </p>
            {shown.length ? (
              <ul>
                {shown.map((name, i) => (
                  <li key={`${i}-${name}`}>{name}</li>
                ))}
                {n > shown.length ? <li className="growth-review-more">and {(n - shown.length).toLocaleString("en-GB")} more</li> : null}
              </ul>
            ) : null}
            <a className="growth-section-link" href={`/journeys/${id}?people=held`}>
              Choose who goes in <Icon name="arrow-right" size={14} />
            </a>
          </div>
        }
      />
    ),
    decision: item.decide
      ? {
          confirm: RELEASE_SAYS.journeyHeld,
          blocked: null,
          release: input(letInHeldAction.bind(null, id), { count: n }),
          done: { words: `${some === "1 person" ? "1 person let in" : `${some} let in`}: they start at the first step.` },
          sendBack: bare(leaveOutHeldAction.bind(null, id)),
          sendBackLabel: "Leave them out",
          sendBackDone: "They do not enter, and are recorded as left out while waiting.",
          reason: false,
        }
      : null,
    readOnly: item.decide ? null : managerNote(`Only a person who can manage ${HEAD.place} lets them in`),
  };
}

async function pageReview(db: Db, item: WaitingItem): Promise<ReviewView | null> {
  const view = await pageView(db, item.id);
  if (!view?.ask) return null;
  const document = await pageDocument(db, view);
  if (!document) return null;
  const { asked, html } = document;
  const fix = firstFix((await checkPageNow(db, asked.document, view.page.domainId)).problems);
  const address = view.address.replace(/^https?:\/\//, "");
  // Publishing while the page's test runs ends it, said before the press.
  const testing = (await latestPageTest(db, item.id))?.test.state === "running";
  return {
    body: <ReviewBody item={item} thing={<PreviewFrame html={html} title={`${view.page.name}, version ${asked.number}, as a visitor would see it`} scale={0.5} height={520} eager />} />,
    decision: item.decide
      ? {
          confirm: `${RELEASE_SAYS.pageVersion(address)}${testing ? ` ${PAGE_TEST_WORDS.publishEnds}` : ""}`,
          blocked: fix ? PAGE_REFUSE.cannotGoLive(fix) : null,
          release: bare(publishAskedAction.bind(null, asked.id, view.releaseFingerprint ?? "")),
          done: { words: `Version ${asked.number} is live, as asked.` },
          sendBack: form(sendBackPageAction.bind(null, asked.id)),
          sendBackDone: "Sent back. Nothing goes live.",
          reason: true,
          reasonMax: PAGE_SEND_BACK_MAX,
        }
      : null,
    readOnly: null,
  };
}

async function linkReview(db: Db, item: WaitingItem): Promise<ReviewView | null> {
  const view = await getShortLink(db, item.id);
  if (!view || view.link.state !== "waiting") return null;
  const short = view.shortAddress;
  return {
    body: (
      <ReviewBody
        item={item}
        thing={
          <dl className="growth-review-link">
            <div>
              <dt>The short address</dt>
              <dd className="growth-review-mono">{short.replace(/^https?:\/\//, "")}</dd>
            </div>
            <div>
              <dt>Sends people to</dt>
              <dd>{view.page ? `The page ${view.page.name}${view.page.live ? "" : ", which is not live yet"}` : (view.link.destination ?? "Nowhere yet")}</dd>
            </div>
            {view.goesTo ? (
              <div>
                <dt>With its tags</dt>
                <dd className="growth-review-mono">{view.goesTo.replace(/^https?:\/\//, "")}</dd>
              </div>
            ) : null}
          </dl>
        }
      />
    ),
    decision: item.decide
      ? {
          confirm: RELEASE_SAYS.linkOn,
          blocked: null,
          release: form(answerLinkAskAction.bind(null, item.id, true, view.fingerprint)),
          done: { words: `${view.link.name} is live.` },
          sendBack: form(answerLinkAskAction.bind(null, item.id, false, "")),
          sendBackDone: "Sent back. The link stays off.",
          reason: true,
          reasonMax: LINK_LIMITS.reason,
        }
      : null,
    readOnly: null,
  };
}

