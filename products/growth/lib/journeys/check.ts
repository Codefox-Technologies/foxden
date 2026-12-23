import { checkConditions, conditionRules } from "@/lib/design/conditions-server";
import { createHash } from "node:crypto";
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { isGroup, readRules, type RuleGroup } from "@/lib/audience/rules/tree";
import type { User } from "@/lib/auth/session";
import { HEAD } from "@/lib/brand/head";
import { frequencyCap } from "@/lib/campaigns/cap";
import { stable } from "@/lib/campaigns/fingerprint";
import { ADDRESS_CHECK, companyAddress, refuseWithoutAddress } from "@/lib/company/address";
import type { DbOrTx } from "@/lib/db/client";
import { destinations, fennecStageNames, forms, journeys, journeyStepTranslations, journeyVersions, segments, sequences, topics, users } from "@/lib/db/schema";
import { linked } from "@/lib/fennec/state";
import { fennecTakesTasks } from "./fennec-tasks";
import { CUSTOMER_RULES, topicAskedOnly, TOPICS_RULE_COPY, topicsOffOnly } from "./topics-rule";
import { runEmailChecks } from "@/lib/design/checks";
import { checkDocument } from "@/lib/design/document";
import { designContext, personValues } from "@/lib/design/context";
import { mustFix, type Finding } from "@/lib/design/findings";
import { renderEmail } from "@/lib/design/render";
import { refusalFor } from "@/lib/design/templates";
import { MAIL_OFF, mailConfigured } from "@/lib/email/transport";
import { asksSeen } from "@/lib/feedback/asks";
import { dailyAllowance, domainSpread, type Allowance } from "@/lib/mail/allowance";
import { mayCarry, senderOf } from "@/lib/mail/senders";
import { messages, spreadWords } from "@/lib/mail/words";
import { cohortCount, matchCount } from "./conditions";
import { dealConditions } from "./stages";
import { SUITE_TRIGGERS, type SuiteTriggerKind } from "./kinds/suite";
import { suiteTriggerLinks } from "./suite-links";
import { mayReadRevenue } from "@/lib/revenue/revenue";
import { scoringTriggerProblems } from "@/lib/scoring/journeys";
import {
  checkDefinition,
  conditionsOf,
  emailSteps,
  places,
  segmentIdsOf,
  type Condition,
  type EmailStep,
  type JourneyDefinition,
  type Step,
} from "./definition";
import { languageLabel } from "@/lib/languages/codes";
import { LANGUAGES_COPY } from "@/lib/languages/words";
import { olderThanEmail } from "@/lib/campaigns/translations";
import { namesFor, workingVersion, type JourneyWithVersions, type VersionRow } from "./journeys";
import { describeChanges } from "./changes";
import { andList, DEALS_COUNT, describeEffects, JOURNEY_COPY, JOURNEY_REFUSE, triggerWords } from "./words";
import { people, placed, split } from "./moves";

/**
 * A start, a publish and a release refuse on the first blocking sentence, so the screen, the tool and the rule never
 * disagree.
 */

export interface JourneyCheck {
  version: VersionRow;
  blocking: string[];
  advice: string[];
  /** Null for a trigger that does not let in who matches now. */
  cohort: number | null;
  changes: string[];
  effects: string[];
  screenEffects: string[];
  languages: string[];
  positions: { move: number; stay: number } | null;
  fingerprint: string;
  allowance: Allowance;
  findings: Array<{ stepId: string; findings: Finding[] }>;
}

const label = (s: Pick<Step, "label">): string => `“${s.label}”`;

export function blockedSentence(blocking: readonly string[]): string | null {
  const [first, ...rest] = blocking;
  if (!first) return null;
  return rest.length ? `${first} (and ${rest.length} more thing${rest.length === 1 ? "" : "s"} to fix before it can start)` : first;
}

/** The rules of every segment a definition names, as they are now (null for one that is gone). */
export async function currentSegments(dbx: DbOrTx, def: JourneyDefinition, lock = false): Promise<Map<string, { name: string; kind: string; rules: unknown; archived: boolean } | null>> {
  const ids = segmentIdsOf(def);
  const out = new Map<string, { name: string; kind: string; rules: unknown; archived: boolean } | null>(ids.map((id) => [id, null]));
  if (!ids.length) return out;
  const q = dbx.select({ id: segments.id, name: segments.name, kind: segments.kind, rules: segments.rules, archivedAt: segments.archivedAt }).from(segments).where(inArray(segments.id, ids));
  for (const r of await (lock ? q.for("share") : q)) out.set(r.id, { name: r.name, kind: r.kind, rules: r.rules, archived: r.archivedAt !== null });
  return out;
}

/**
 * What a person looked at: the definition, the topic's audience rule, the rules of every segment it names and what
 * its emails' asks draw, as they are now. Inside a transaction, `lock` holds the topic, the segments and the asks
 * until the caller commits, so none changes between the comparison and the release.
 */
export async function journeyFingerprint(dbx: DbOrTx, version: Pick<VersionRow, "id" | "definition">, opts: { lock?: boolean } = {}): Promise<string> {
  const def = version.definition;
  const topicQuery = def.topic_id ? dbx.select({ rule: topics.audienceRule }).from(topics).where(eq(topics.id, def.topic_id)).limit(1) : null;
  const [topic] = topicQuery ? await (opts.lock ? topicQuery.for("share") : topicQuery) : [];
  const segs = await currentSegments(dbx, def, opts.lock);
  // Undefined for a journey whose emails ask nothing, so its fingerprint is as it always was.
  const asks = await asksSeen(dbx, { blocks: emailSteps(def).flatMap((s) => s.document.blocks) }, opts);
  // Where its Webhook steps post: re-pointing one after the look makes the release stale. Undefined without one, so
  // such a fingerprint is as it was.
  const hookIds = [...new Set(places(def).flatMap((p) => (p.step.kind === "webhook" && p.step.destination_id ? [p.step.destination_id] : [])))];
  const hooks = hookIds.length
    ? Object.fromEntries((await dbx.select({ id: destinations.id, kind: destinations.kind, hint: destinations.addressHint }).from(destinations).where(inArray(destinations.id, hookIds))).map((d) => [d.id, { kind: d.kind, hint: d.hint }]))
    : undefined;
  // A release is bound to the steps' translations too. Share-locked inside a transaction, so none changes between the
  // comparison and the release. Undefined for a journey whose steps have none.
  const translationsQuery = dbx.select({ stepId: journeyStepTranslations.stepId, language: journeyStepTranslations.language, state: journeyStepTranslations.state, subject: journeyStepTranslations.subject, document: journeyStepTranslations.document }).from(journeyStepTranslations).where(eq(journeyStepTranslations.journeyVersionId, version.id)).orderBy(journeyStepTranslations.stepId, journeyStepTranslations.language);
  const rows = await (opts.lock ? translationsQuery.for("share") : translationsQuery);
  const translations = rows.length ? rows : undefined;
  // The name and daily number of each sequence an Add to outreach step names: a sequence renamed or let enrol more a
  // day after the look makes the release stale. Undefined without such a step.
  const seqIds = [...new Set(places(def).flatMap((p) => (p.step.kind === "outreach" && p.step.sequence_id ? [p.step.sequence_id] : [])))];
  const seqQuery = seqIds.length ? dbx.select({ id: sequences.id, name: sequences.name, dailyNew: sequences.dailyNew }).from(sequences).where(inArray(sequences.id, seqIds)) : null;
  const outreach = seqQuery ? Object.fromEntries((await (opts.lock ? seqQuery.for("share") : seqQuery)).map((s) => [s.id, { name: s.name, daily: s.dailyNew }])) : undefined;
  const seen = { definition: def, rule: topic?.rule ?? null, segments: Object.fromEntries([...segs].map(([id, s]) => [id, s ? { kind: s.kind, rules: s.rules } : null])), asks, hooks, translations, outreach };
  return createHash("sha256").update(stable(seen)).digest("base64url").slice(0, 22);
}

/**
 * The rule trees that decide who gets an email, for review gating (`lib/feedback/check.ts`): the trigger's, each if /
 * else on the way, whichever lane holds the email, and an exit that takes people out before it.
 */
export function rulesBefore(def: JourneyDefinition, stepId: string, segs: Map<string, { rules: unknown } | null>): RuleGroup[] {
  const out: RuleGroup[] = [];
  const add = (c: Condition) => {
    if (c.kind === "rules") out.push(c.rules);
    else if (c.kind === "segment") {
      const rules = c.frozen ? c.frozen.rules : (segs.get(c.segment_id)?.rules ?? null);
      const read = rules ? readRules(rules) : null;
      if (read && !("error" in read)) out.push(read.rules);
    }
  };
  if (def.trigger.kind === "matches") add(def.trigger.condition);
  if (def.exit.when) add(def.exit.when);
  if (def.exit.on_goal && def.goal) add(def.goal.condition);
  const all = places(def);
  let p = all.find((x) => x.step.id === stepId) ?? null;
  while (p?.parent) {
    if (p.parent.step.kind === "branch") add(p.parent.step.condition);
    p = p.parent;
  }
  return out;
}

export function topicsBefore(def: JourneyDefinition): string[] {
  const ids = [def.topic_id, def.trigger.kind === "topic_joined" ? def.trigger.topic_id : null];
  return [...new Set(ids.filter((id): id is string => id !== null))];
}

/**
 * A count over a journey that reads Fennec's deals, put to a topic of one's own, would say whether any one person
 * sits at a deal stage: kept from a person who may not see revenue.
 */
export async function dealCountsHidden(dbx: DbOrTx, def: JourneyDefinition, viewer: User): Promise<boolean> {
  return dealConditions(def).size > 0 && !(await mayReadRevenue(dbx, viewer));
}

/**
 * `viewer`'s counts are kept back as `dealCountsHidden` says; a release reads it with no viewer and takes the real
 * count.
 */
export async function checkJourney(dbx: DbOrTx, j: JourneyWithVersions, by: Pick<User, "name" | "email"> | null, now: Date = new Date(), opts: { version?: VersionRow; viewer?: User } = {}): Promise<JourneyCheck> {
  const version = opts.version ?? workingVersion(j)!;
  const def = version.definition;
  const started = j.journey.startedAt !== null;
  const names = await namesFor(dbx, def);
  const blocking: string[] = [];
  const advice: string[] = [];
  const push = (list: string[], s: string) => {
    if (!list.includes(s)) list.push(s);
  };

  if (!(await mailConfigured(dbx))) push(blocking, MAIL_OFF);
  // Advice by default; a block only where the workspace refuses to send without one.
  if (!(await companyAddress(dbx))?.trim()) {
    if (await refuseWithoutAddress(dbx)) push(blocking, ADDRESS_CHECK.block);
    else push(advice, ADDRESS_CHECK.advice);
  }

  if (!def.topic_id) push(blocking, "Choose the topic its emails go out on: every journey's email goes out on one.");
  else {
    const [t] = await dbx.select({ name: topics.name, archivedAt: topics.archivedAt }).from(topics).where(eq(topics.id, def.topic_id)).limit(1);
    if (!t) push(blocking, JOURNEY_REFUSE.noTopic);
    else if (t.archivedAt) push(blocking, `${t.name} is archived, and nothing goes out on an archived topic. ${started ? "Restore the topic, or duplicate the journey to send on another." : "Choose a live topic."}`);
  }

  // A journey keeps sending, so every sender's domain must pass.
  const senderIds = [...new Set([def.sender_id, ...emailSteps(def).map((e) => e.sender_id ?? def.sender_id)])];
  const domainIds = new Set<string>();
  for (const id of senderIds) {
    if (!id) {
      push(blocking, JOURNEY_REFUSE.noSender);
      continue;
    }
    const s = await senderOf(dbx, id);
    if (s) domainIds.add(s.domainId);
    const carry = mayCarry(s, "self");
    if (!s) push(blocking, "A sender it names is no longer here: choose another on its settings.");
    else if (carry) push(blocking, carry);
    else if (s.domainStatus !== "passing") push(blocking, JOURNEY_COPY.domain(s.domain));
  }

  for (const p of checkDefinition(def)) push(p.level === "fix" ? blocking : advice, p.sentence);

  const off = [...new Set(places(def).flatMap((p) => (p.step.kind === "topic_off" ? p.step.topic_ids : [])))];
  if (off.length) {
    const rows = await dbx.select({ id: topics.id, name: topics.name, archivedAt: topics.archivedAt }).from(topics).where(inArray(topics.id, off));
    for (const id of off) {
      const row = rows.find((r) => r.id === id);
      if (!row) push(blocking, "A topic it takes people off is no longer here: choose another.");
      else if (row.archivedAt) push(blocking, `${row.name} is archived: choose a live topic to take people off.`);
    }
  }
  const on = [...new Set(places(def).flatMap((p) => (p.step.kind === "topic_on" ? p.step.topic_ids : [])))];
  if (places(def).some((p) => p.step.kind === "topic_on") && (await topicsOffOnly(dbx))) push(blocking, TOPICS_RULE_COPY.refuse);
  if (on.length) {
    const rows = await dbx.select({ id: topics.id, name: topics.name, archivedAt: topics.archivedAt, rule: topics.audienceRule }).from(topics).where(inArray(topics.id, on));
    for (const id of on) {
      const row = rows.find((r) => r.id === id);
      if (!row) push(blocking, "A topic it puts people on is no longer here: choose another.");
      else if (row.archivedAt) push(blocking, `${row.name} is archived: choose a live topic to put people on.`);
      // Someone put on as a customer is mailed only where the topic's rule takes customers.
      else if (!CUSTOMER_RULES.includes(row.rule)) push(blocking, topicAskedOnly(row.name));
    }
  }
  const told = [...new Set(places(def).flatMap((p) => (p.step.kind === "notify" ? p.step.member_ids : [])))];
  if (told.length) {
    const here = new Set((await dbx.select({ id: users.id }).from(users).where(inArray(users.id, told))).map((u) => u.id));
    for (const p of places(def)) {
      if (p.step.kind === "notify" && p.step.member_ids.some((id) => !here.has(id))) push(blocking, `Someone “${p.step.label}” tells no longer uses ${HEAD.name}: choose someone else.`);
    }
  }
  const hooks = places(def).flatMap((p) => (p.step.kind === "webhook" && p.step.destination_id ? [{ step: p.step, id: p.step.destination_id }] : []));
  if (hooks.length) {
    const rows = await dbx.select({ id: destinations.id, name: destinations.name, kind: destinations.kind, state: destinations.state }).from(destinations).where(inArray(destinations.id, hooks.map((h) => h.id)));
    for (const h of hooks) {
      const d = rows.find((r) => r.id === h.id);
      if (!d) push(blocking, `The webhook “${h.step.label}” posts to is no longer here: choose another.`);
      else if (d.kind !== "webhook") push(blocking, `${d.name} is a ${d.kind === "slack" ? "Slack" : "Teams"} channel: “${h.step.label}” posts only to a webhook.`);
      else if (d.state === "off") push(blocking, `${d.name} is turned off: turn it on, on Settings, Connections, or choose another for “${h.step.label}”.`);
      else if (d.state === "failing") push(advice, `${d.name} is failing: what “${h.step.label}” posts waits until a person tries it again on its page.`);
    }
  }
  for (const s of await startsOthers(dbx, def, j.journey.id)) push(advice, s);
  const first = def.steps[0];
  if (first?.kind === "email" && !first.past_cap && (await frequencyCap(dbx))) {
    push(advice, `Someone at the frequency cap waits for ${label(first)} until they are under it. Let it go past the cap?`);
  }

  const t = def.trigger;
  if (t.kind === "topic_joined") {
    if (!t.topic_id) push(blocking, "Choose the topic that starts it.");
    else {
      const [row] = await dbx.select({ name: topics.name, archivedAt: topics.archivedAt }).from(topics).where(eq(topics.id, t.topic_id)).limit(1);
      if (!row) push(blocking, "The topic that starts it is no longer here: choose another.");
      else if (row.archivedAt) push(blocking, `${row.name}, the topic that starts it, is archived: choose another.`);
    }
  }
  if (t.kind === "form_signup") {
    if (!t.form_id) push(blocking, "Choose the form that starts it.");
    else {
      const [row] = await dbx.select({ name: forms.name, archivedAt: forms.archivedAt, switchedOffAt: forms.switchedOffAt }).from(forms).where(eq(forms.id, t.form_id)).limit(1);
      if (!row) push(blocking, "The form that starts it is no longer here: choose another.");
      else if (row.archivedAt) push(blocking, `The form ${row.name} is archived: choose another, or restore it.`);
      // A form a tool made while the hold is on takes no sign-ups until a person turns it on.
      else if (row.switchedOffAt) push(advice, `The form ${row.name} takes no sign-ups until a person turns it on, on its page: nobody enters through it until then.`);
    }
  }
  if (t.kind === "deal_stage") {
    if (!linked()) push(blocking, `It starts when a deal in Fennec reaches a stage, and ${HEAD.name} is not linked to Fennec on this server (Settings, Connections).`);
    else if (!t.stage_ids.length) push(blocking, "Choose the stages that start it.");
    else {
      const known = new Map(
        (await dbx.select({ id: fennecStageNames.id, name: fennecStageNames.name, archived: fennecStageNames.archived }).from(fennecStageNames).where(and(eq(fennecStageNames.kind, "deal_stage"), inArray(fennecStageNames.id, t.stage_ids), isNull(fennecStageNames.goneAt)))).map((r) => [r.id, r]),
      );
      if (t.stage_ids.some((id) => !known.has(id))) push(blocking, "A stage that starts it is not one Fennec has: choose it again from Fennec's stages.");
      for (const id of t.stage_ids) {
        const k = known.get(id);
        if (k?.archived) push(advice, `${k.name} is archived in Fennec: no deal moves to it now.`);
      }
    }
  }
  const suite = SUITE_TRIGGERS[t.kind as SuiteTriggerKind];
  if (suite && !suiteTriggerLinks()[suite.product]) push(blocking, `It starts when ${suite.when}, and ${HEAD.name} is not linked to ${suite.name} on this server. An Owner links them in Foxden Admin, under Server, Products.`);
  const scoring = await scoringTriggerProblems(dbx, t, def);
  for (const line of scoring.blocking) push(blocking, line);
  for (const line of scoring.advice) push(advice, line);
  if (places(def).some((p) => p.step.kind === "fennec_task")) {
    if (!linked()) push(blocking, `It makes tasks in Fennec, and ${HEAD.name} is not linked to Fennec on this server (Settings, Connections).`);
    else {
      const takes = await fennecTakesTasks();
      if (takes === false) push(blocking, "The Fennec this server is linked to does not take tasks yet: update Fennec, or take the Task in Fennec step out.");
      else if (takes === null) push(advice, "Fennec did not answer just now, so whether it takes tasks is not known: its tasks wait until it does.");
    }
  }
  const segs = await currentSegments(dbx, def);
  for (const { condition } of conditionsOf(def)) {
    if (condition.kind !== "segment" || condition.frozen) continue;
    const s = segs.get(condition.segment_id);
    if (!s) push(blocking, "A segment it reads is no longer here: choose another.");
    else if (s.archived) push(blocking, `The segment ${s.name} is archived: choose another, or restore it.`);
  }
  if (started && version.state === "live") {
    for (const { condition } of conditionsOf(def)) {
      if (condition.kind !== "segment" || !condition.frozen) continue;
      const s = segs.get(condition.segment_id);
      if (s && stable(s.rules) !== stable(condition.frozen.rules) && condition.frozen.segment_kind === "dynamic") push(advice, JOURNEY_COPY.segmentChanged(condition.frozen.name));
    }
  }

  const ctx = await designContext(dbx);
  const values = by ? personValues(by, ctx.company.name) : { company: ctx.company.name };
  const findings: JourneyCheck["findings"] = [];
  // Each ready translation is checked as the email is, since it goes in the email's place to its readers.
  const translated = (await dbx.select().from(journeyStepTranslations).where(and(eq(journeyStepTranslations.journeyVersionId, version.id), eq(journeyStepTranslations.state, "ready")))).sort((a, b) => a.language.localeCompare(b.language));
  const checkTranslations = async (e: EmailStep) => {
    for (const t of translated.filter((r) => r.stepId === e.id)) {
      const named = `${label(e)}, ${languageLabel(t.language).replace(/ \(.*\)$/, "")}`;
      const read = checkDocument(t.document, { attributeKeys: new Set(ctx.attributeKeys) });
      const bad = [...read.problems.filter((p) => p.level === "fix"), ...(read.document ? await checkConditions(dbx, read.document) : [])];
      if (!read.document || bad.length) {
        push(blocking, `${named}: ${refusalFor(bad.length ? bad : read.problems).replace("before it can be saved", "before it can go")}`);
        continue;
      }
      const drawn = renderEmail(read.document, { ...ctx, values, show: "every", ...(t.subject ? { subject: t.subject } : {}) }).findings.filter((f) => f.rule !== "address.missing");
      const fixes = mustFix(drawn);
      if (fixes.length) push(blocking, `${named}: ${refusalFor(fixes).replace("before it can be saved", "before it can go")}`);
      for (const f of drawn) if (f.level === "advice") push(advice, `${named}: ${f.where ? `${f.where}: ` : ""}${f.sentence}`);
      const areas = await runEmailChecks(dbx, { kind: "journey", id: j.journey.id, step: e.id, document: read.document, subject: t.subject, audience: { rules: rulesBefore(def, e.id, segs), topics: topicsBefore(def), words: triggerWords(def.trigger, names) }, conditions: await conditionRules(dbx, read.document) });
      for (const s of areas.blocking) push(blocking, `${named}: ${s}`);
      for (const s of areas.advice) push(advice, `${named}: ${s}`);
    }
  };
  for (const e of emailSteps(def)) {
    await checkTranslations(e);
    const { document, problems } = checkDocument(e.document, { attributeKeys: new Set(ctx.attributeKeys) });
    // Every block is read, whoever it shows to.
    const unreadable = [...problems.filter((p) => p.level === "fix"), ...(document ? await checkConditions(dbx, document) : [])];
    if (!document || unreadable.length) {
      push(blocking, `${label(e)}: ${refusalFor(unreadable.length ? unreadable : problems).replace("before it can be saved", "before it can go")}`);
      continue;
    }
    const rendered = renderEmail(document, { ...ctx, values, show: "every", ...(e.subject ? { subject: e.subject } : {}) }).findings.filter((f) => f.rule !== "address.missing");
    findings.push({ stepId: e.id, findings: rendered });
    const fixes = mustFix(rendered);
    if (fixes.length) push(blocking, `${label(e)}: ${refusalFor(fixes).replace("before it can be saved", "before it can go")}`);
    for (const f of rendered) if (f.level === "advice") push(advice, `${label(e)}: ${f.where ? `${f.where}: ` : ""}${f.sentence}`);
    const areas = await runEmailChecks(dbx, { kind: "journey", id: j.journey.id, step: e.id, document, subject: e.subject, audience: { rules: rulesBefore(def, e.id, segs), topics: topicsBefore(def), words: triggerWords(def.trigger, names) }, conditions: await conditionRules(dbx, document) });
    for (const s of areas.blocking) push(blocking, `${label(e)}: ${s}`);
    for (const s of areas.advice) push(advice, `${label(e)}: ${s}`);
  }

  const live = j.live;
  const triggerChanged = !live || stable(live.definition.trigger) !== stable(def.trigger);
  const hidden = opts.viewer ? await dealCountsHidden(dbx, def, opts.viewer) : false;
  if (hidden) push(advice, DEALS_COUNT);
  const cohort = hidden ? null : !started || (version.state !== "live" && triggerChanged) ? await cohortCount(dbx, j.journey.id, def, now) : null;
  if (!hidden && (t.kind === "matches" || t.kind === "quiet")) {
    const n = cohort ?? (await matchCount(dbx, j.journey.id, def, now));
    if (n === 0) push(advice, "Nobody matches its trigger now: it lets people in as they come to match.");
  }
  if (cohort !== null && cohort > def.entry.daily_limit) {
    push(advice, `${cohort.toLocaleString("en-GB")} people would enter as it starts, more than its daily limit of ${def.entry.daily_limit.toLocaleString("en-GB")}: the start lets in the number you see, and from then on at most ${def.entry.daily_limit.toLocaleString("en-GB")} a day.`);
  }
  const allowance = await dailyAllowance(dbx, now);
  // The days the first wave's emails spread over, for the domain that spreads them longest, in place of the daily
  // limit's sentence.
  let spread: { domain: string; days: number[] } | null = null;
  if (cohort !== null && cohort > 0) {
    for (const domainId of [...domainIds].sort()) {
      const s = await domainSpread(dbx, domainId, cohort, allowance, now);
      if (s && (!spread || s.days.length > spread.days.length)) spread = s;
    }
  }
  if (spread) push(advice, spreadWords(spread));
  else if (cohort !== null && cohort > allowance.left) {
    push(advice, `Its emails share the daily limit of ${messages(allowance.limit)} with emails: ${allowance.left > 0 ? `${messages(allowance.left)} can go today` : "today's is used up"}, and the rest go from midnight UTC.`);
  }

  let changes: string[] = [];
  let positions: JourneyCheck["positions"] = null;
  if (started && live && version.id !== live.id) {
    changes = describeChanges(live.definition, def, { before: await namesFor(dbx, live.definition), after: names }, new Map([...segs].map(([id, s]) => [id, s ? s.rules : null])));
    positions = await positionsFor(dbx, j.journey.id, def);
  }
  const name = (code: string) => languageLabel(code).replace(/ \(.*\)$/, "");
  const languages = emailSteps(def).flatMap((e) => {
    const ready = translated.filter((t) => t.stepId === e.id);
    return ready.length ? [LANGUAGES_COPY.journeyStepLanguages(label(e), ready.map((t) => name(t.language)), ready.filter((t) => olderThanEmail(t, e)).map((t) => name(t.language)))] : [];
  });
  return { version, blocking, advice, cohort, changes, effects: describeEffects(def, names), screenEffects: describeEffects(def, names, true), languages, positions, fingerprint: await journeyFingerprint(dbx, version), allowance, findings };
}

function readsOf(tree: RuleGroup): { tags: Set<string>; attributes: Set<string>; topics: Set<string> } {
  const out = { tags: new Set<string>(), attributes: new Set<string>(), topics: new Set<string>() };
  const walk = (g: RuleGroup) => {
    for (const n of g.rules) {
      if (isGroup(n)) walk(n);
      else if (n.field === "tag") for (const v of Array.isArray(n.value) ? n.value : [n.value]) typeof v === "string" && out.tags.add(v);
      else if (n.field === "attribute" && n.key) out.attributes.add(n.key);
      else if (n.field === "topic" && n.key) out.topics.add(n.key);
    }
  };
  walk(tree);
  return out;
}

/**
 * Advice only: one journey cannot loop, and a ring of them is bounded by each one's daily limit, its re-entry rule
 * and the cap on the email they send.
 */
export async function startsOthers(dbx: DbOrTx, def: JourneyDefinition, journeyId: string): Promise<string[]> {
  const steps = places(def).map((p) => p.step);
  const writes = {
    tags: steps.flatMap((s) => (s.kind === "tag" ? s.tags.map((t) => [t, s.remove] as const) : [])),
    attributes: steps.flatMap((s) => (s.kind === "field" ? [s.attribute_key] : [])),
    topics: steps.flatMap((s) => (s.kind === "topic_off" || s.kind === "topic_on" ? s.topic_ids : [])),
  };
  if (!writes.tags.length && !writes.attributes.length && !writes.topics.length) return [];
  const live = await dbx
    .select({ name: journeys.name, definition: journeyVersions.definition })
    .from(journeys)
    .innerJoin(journeyVersions, eq(journeyVersions.id, journeys.liveVersionId))
    .where(and(eq(journeys.state, "live"), ne(journeys.id, journeyId)));
  const out: string[] = [];
  for (const other of live) {
    const t = other.definition.trigger;
    if (t.kind !== "matches") continue;
    let rules: unknown = null;
    if (t.condition.kind === "rules") rules = t.condition.rules;
    else rules = t.condition.frozen ? t.condition.frozen.rules : ((await currentSegments(dbx, other.definition)).get(t.condition.segment_id)?.rules ?? null);
    const read = rules ? readRules(rules) : null;
    if (!read || "error" in read) continue;
    const reads = readsOf(read.rules);
    for (const [tag, remove] of writes.tags) {
      if (reads.tags.has(tag)) out.push(remove ? `Taking ${tag} off can start “${other.name}”, which reads that tag.` : `Tagging ${tag} can start “${other.name}”, which starts when someone has that tag.`);
    }
    for (const key of writes.attributes) if (reads.attributes.has(key)) out.push(`Setting ${key} can start “${other.name}”, which reads that attribute.`);
    const topicsRead = writes.topics.filter((id) => reads.topics.has(id));
    if (topicsRead.length) {
      const named = await dbx.select({ name: topics.name }).from(topics).where(inArray(topics.id, topicsRead));
      out.push(`Taking people off ${andList(named.map((n) => n.name))} can start “${other.name}”, which reads that topic.`);
    }
  }
  return [...new Set(out)];
}

export async function positionsFor(dbx: DbOrTx, journeyId: string, def: JourneyDefinition): Promise<{ move: number; stay: number }> {
  const groups = await placed(dbx, journeyId);
  if (!groups.length) return { move: 0, stay: 0 };
  const versions = await dbx.select({ id: journeyVersions.id, definition: journeyVersions.definition }).from(journeyVersions).where(inArray(journeyVersions.id, [...new Set(groups.map((g) => g.versionId))]));
  const { move, stay } = split(groups, new Map(versions.map((v) => [v.id, v.definition])), def);
  return { move: people(move), stay: people(stay) };
}
