/**
 * Files a call, for each new push.
 * 1. Only where call notes are on and the brain has an identity; else the call waits, within its days. A
 * phone call is read from Cape first, every time, since Cape is the state and its event only a hint; it
 * never goes to the space for calls with no company.
 * 2. Placed by Fennec: each company the outside people are filed under has its client space get the call,
 * if the identity can open it. With no company, a call shared with the organisation goes to
 * `unmatchedSpaceId`; one that is not shared never does, and leaves it if it was filed there. What a
 * waiting call waits on is kept in `waiting_on`. With `makeSpaces` on, a company with no space is given
 * one first (./company-space.ts), and an earlier copy is moved by `moveFromNoCompany`'s rule.
 * 3. One page per call and space, keyed, written as the identity through the functions MCP's own tools
 * call. Every version is marked as outside text.
 * 4. A later push first purges, whatever the switches say, every line the brain filed that the push no
 * longer carries (./scrub.ts). Then only what changed since the brain's own last text (`filed_markdown`)
 * is applied to the page, so a person's lines stay; where both changed a passage, theirs stays and the new
 * text is a suggestion.
 */
import { and, desc, eq, isNull, ne, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import type { CapeCall } from "@codefox/shared/contracts/library-cape.ts";
import type { FennecPlacementAnswer } from "@codefox/shared/contracts/library-fennec.ts";
import { changeBy } from "@/lib/changes/by";
import { env, type Env } from "@/lib/config/env";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { audit, brainCallPages, brainCalls, commentThreads, pageChanges, pageProposals, pages, proposals, roomItems, shares, spaces, versions, type BrainCallPayload, type BrainCallWaitingOn } from "@/lib/db/schema";
import { withPageLock } from "@/lib/doc/log";
import { newId } from "@/lib/ids";
import { placeContacts, type Looked } from "@/lib/integrations/fennec/lookup";
import { createDocPage } from "@/lib/mcp/save";
import { KeyTakenError } from "@/lib/pages/keys";
import { movePage, writePageKey } from "@/lib/pages/write";
import { proposeNewPage } from "@/lib/proposals/new-page";
import { proposeEdit, withdrawProposal } from "@/lib/proposals/write";
import { getSpace } from "@/lib/spaces/access";
import { companyType } from "@/lib/spaces/types";
import { mergeBlocks } from "@/lib/write/merge";
import { moveToSpace } from "@/lib/write/move";
import { sharesOn } from "@/lib/write/pins";
import { markUntrusted } from "@/lib/write/untrusted";
import { writeOrPropose } from "@/lib/write/write";
import { brainAgentIds, brainIdentity, type IdentityDeps } from "../identity";
import { queuePage } from "../page/keep";
import { beginRun, finishRun, nextStep, recordItem, RunStopped, type Run } from "../runs";
import { listenOptions, orgSwitch, whyOff } from "../settings";
import { ownTextBefore, refile, same } from "../refile";
import { brainsOwn, fromBrainProposals, type Brain } from "../whose";
import { LASTING_REFUSALS, spaceForCompany } from "./company-space";
import { forgetCall, withCallLock } from "./forget";
import { momentOn, momentOnSince } from "../moments/receive";
import { capeCallId, capeFacts, capePayload, isCapeCall, readCapeCall, type CapeDeps } from "./cape";
import { brainFiling } from "./may-file";
import { callSlot, hashOf, withdrawCall } from "./receive";
import { CALLS_FOLDER_KEY, callKey, callTitle, renderCall, type Placement } from "./render";
import { acceptedPage, scrubFiled } from "./scrub";

export interface ListenDeps extends IdentityDeps {
  env?: Env;
  place?: (organisationId: string, emails: string[], opts?: { contactIds?: string[] }) => Promise<Looked<FennecPlacementAnswer>>;
  capeFetch?: typeof fetch;
  now?: Date;
  /** A test's seam: runs after the move's first check of a call page and before the move itself (`moveFromNoCompany`). */
  beforeMove?: (pageId: string) => Promise<void>;
}

export type FileOutcome =
  | { status: "filed"; runId: string; spaces: string[]; notFiled: Array<{ spaceId: string; why: string }> }
  | { status: "waiting"; waitingFor: string }
  | { status: "skipped"; why: string };

/** How long a call waits to be asked about again: Fennec unreachable, and Fennec knowing nobody on it yet or no agent to act as (one switched back on asks nothing itself). */
const RETRY_UNREACHABLE_MS = 60 * 60_000;
const RETRY_NO_CLIENT_MS = 6 * 60 * 60_000;
/** A phone call whose notes Cape is still writing is asked about again by the next hourly sweep after this. */
const RETRY_WRITING_MS = 15 * 60_000;
/**
 * A phone call with nothing written is asked about again only once a day: most never gain a word, and each
 * ask is a read of Cape and a row in its access log. Nothing Library hears tells a call that never
 * connected from one a voicemail's summary may still reach.
 */
const RETRY_EMPTY_MS = 24 * 60 * 60_000;

const NOTE = "Notes of a call, from Arctic.";
const PHONE_NOTE = "Notes of a phone call, from Cape.";
const COPY_NOTE = " An earlier copy, filed before its company had a space here, went to the trash of the space it was in.";
const CLASH_NOTE = "The call's notes changed where this page was edited by hand. The page keeps what was written; this is the new text for those passages.";
const FOLDER_TEXT = "Notes of calls with this company, filed from Arctic. Each page links to its call, its company and its deal.\n";
const PHONE_FOLDER_TEXT = "Notes of calls with this company, filed from Arctic's meetings and Cape's phone calls. Each page links to its company and its deal.\n";
const NO_COMPANY_FOLDER_TEXT = "Notes of calls shared with the whole organisation that match no company, filed from Arctic. Each page links to its call.\n";

async function wait(db: Db, organisationId: string, meetingId: string, waitingFor: string, retryMs: number | null, now: Date, waitingDays: number, waitingOn: BrainCallWaitingOn | null = null, placedRetry = false): Promise<FileOutcome> {
  const placeAfter = retryMs === null ? null : new Date(now.getTime() + retryMs);
  const theCall = and(eq(brainCalls.organisationId, organisationId), eq(brainCalls.meetingId, meetingId));
  await db.update(brainCalls).set({ waitingFor, waitingOn, placeAfter }).where(and(theCall, eq(brainCalls.status, "waiting")));
  // A placed call asked about again for its company's space that Fennec did not answer keeps its next try.
  if (placedRetry && placeAfter) await db.update(brainCalls).set({ placeAfter }).where(and(theCall, eq(brainCalls.status, "placed")));
  // A placed call left on no page (taken out of the space for calls with no company, and nowhere else to go) waits
  // again, asked about and forgotten after its days like any waiting call: never `placed` with nothing.
  const [back] = await db
    .update(brainCalls)
    .set({ status: "waiting", waitingFor, waitingOn, placeAfter, forgetAt: new Date(now.getTime() + waitingDays * 86_400_000) })
    .where(and(theCall, eq(brainCalls.status, "placed"), sql`NOT EXISTS (SELECT 1 FROM ${brainCallPages} WHERE ${brainCallPages.organisationId} = ${organisationId} AND ${brainCallPages.meetingId} = ${meetingId})`))
    .returning({ payload: brainCalls.payload });
  // A phone call on no page holds its facts again, never its words (./cape.ts `capeFacts`).
  if (back?.payload && isCapeCall(meetingId)) {
    const facts = capeFacts(back.payload);
    await db.update(brainCalls).set({ payload: facts, contentHash: hashOf(facts) }).where(and(theCall, eq(brainCalls.status, "waiting")));
  }
  return { status: "waiting", waitingFor };
}

interface Target {
  spaceId: string;
  place: Placement;
}

/** Files one call, holding its lock (`withCallLock`): two filings of one call, or a filing and a forgetting, never overlap. */
export async function fileCall(db: Db, organisationId: string, meetingId: string, deps: ListenDeps = {}): Promise<FileOutcome> {
  return withCallLock(db, organisationId, meetingId, () => fileLocked(db, organisationId, meetingId, deps));
}

async function fileLocked(db: Db, organisationId: string, meetingId: string, deps: ListenDeps): Promise<FileOutcome> {
  const e = deps.env ?? env();
  const now = deps.now ?? new Date();
  let [call] = await db.select().from(brainCalls).where(and(eq(brainCalls.organisationId, organisationId), eq(brainCalls.meetingId, meetingId)));
  if (!call || call.status === "withdrawn") return { status: "skipped", why: "no-call" };
  const listen = await orgSwitch(db, organisationId, "listen");
  const options = listenOptions(listen.options);
  const waitHere = (why: string, retryMs: number | null, on: BrainCallWaitingOn | null = null) => wait(db, organisationId, meetingId, why, retryMs, now, options.waitingDays, on);
  // A phone call is read from Cape before anything else, whatever the switches say: Cape is the state.
  const phone = isCapeCall(meetingId);
  // The content the row holds now: a phone call not filed yet holds only its facts, whatever was read (below).
  let held = call.contentHash;
  if (phone) {
    const read = await readFromCape(db, call, { env: e, fetchImpl: deps.capeFetch }, now, waitHere);
    if ("status" in read) return read;
    call = read.call;
    held = read.held;
  }
  if (!call.payload) return { status: "skipped", why: "no-call" };
  // A call not shared with the organisation that the admin no longer asks for (a push that crossed their switching back
  // to shared calls only): withdrawn and forgotten here, never filed. A phone call is never shared, and is asked
  // for by its own moment instead (below).
  if (!call.shared && !phone && options.calls !== "matched") {
    await db
      .update(brainCalls)
      .set({ status: "withdrawn", payload: null, contentHash: null, waitingFor: null, waitingOn: null, placeAfter: null, forgetAt: null })
      .where(and(eq(brainCalls.organisationId, organisationId), eq(brainCalls.meetingId, meetingId)));
    await forgetCall(db, organisationId, meetingId, call.emittedAt.toISOString(), { locked: true });
    return { status: "skipped", why: "not-asked" };
  }
  // First, and whatever the switches say: what Arctic no longer holds leaves every page the call is on, and a call no
  // longer shared with the organisation leaves the space for calls with no company.
  await scrubFiled(db, organisationId, meetingId, call.payload, call.contentHash!);
  if (!call.shared) await forgetCall(db, organisationId, meetingId, call.emittedAt.toISOString(), { withoutCompany: true, locked: true });
  if (await whyOff(db, organisationId, "listen", null, e)) return waitHere("switched-off", null);
  // Nothing written about a meeting yet (Arctic's AI is off, or its notes are still coming): never filed as an empty
  // page. One already filed keeps its pages; a later push with words files it then.
  if (!phone && !arcticSaysAnything(call.payload)) return call.status === "placed" ? { status: "skipped", why: "arctic-empty" } : waitHere("arctic-empty", RETRY_EMPTY_MS);
  if (phone && !(await momentOn(db, organisationId, "cape-calls"))) return waitHere("moment-off", RETRY_NO_CLIENT_MS);
  const identity = await brainIdentity(db, organisationId, { env: e, decide: deps.decide });
  if (!identity.ok) return waitHere("identity", RETRY_NO_CLIENT_MS);
  // Where a call with no company goes: only one shared with the organisation, and only where an admin named a space.
  const unmatched = call.shared ? options.unmatchedSpaceId : null;

  const notFiled: Array<{ spaceId: string; why: string }> = [];
  const targets: Target[] = [];
  /** Companies Fennec named that have no space here: what would place the call. */
  const noSpace: Array<{ id: string; name: string }> = [];
  /** Companies the brain could not give a space, and why, and whether a later try could (`lasting`: never). */
  const refused: Array<{ company: { id: string; name: string }; why: string; spaceId?: string; lasting: boolean }> = [];
  const viewer = identity.viewer;
  const aim = async (spaceId: string, place: Placement) => {
    if (!(await getSpace(db, viewer, { id: spaceId }))) notFiled.push({ spaceId, why: "narrowed" });
    else if (await whyOff(db, organisationId, "listen", spaceId, e)) notFiled.push({ spaceId, why: "space-off" });
    else if (phone && (await whyOff(db, organisationId, "moments", spaceId, e))) notFiled.push({ spaceId, why: "space-off" });
    else if (phone && (await endedBeforeOn(spaceId))) notFiled.push({ spaceId, why: "ended-before-on" });
    else targets.push({ spaceId, place });
  };
  // A phone call is filed in a space only when it ended after the moment was last switched on there
  // (`momentOnSince`). A call already on a page there is kept current whatever the switch did since.
  let filedIn: Set<string> | null = null;
  const endedBeforeOn = async (spaceId: string) => {
    filedIn ??= new Set((await callPages(db, organisationId, meetingId)).map((r) => r.spaceId));
    if (filedIn.has(spaceId)) return false;
    const since = await momentOnSince(db, organisationId, "cape-calls", spaceId);
    return !since || call.emittedAt <= since;
  };
  // A phone call Fennec, answering, now files elsewhere: its pages in the spaces it left are forgotten as a
  // deletion forgets them, and it is filed where Fennec says. Never on Fennec not answering. An Arctic call
  // is not moved here.
  let movedAt: string | null = null;
  const leaveOthers = async (keep: string[]) => {
    if (!phone) return;
    const gone = (await callPages(db, organisationId, meetingId)).map((r) => r.spaceId).filter((id) => !keep.includes(id));
    if (!gone.length) return;
    movedAt = now.toISOString();
    await forgetCall(db, organisationId, meetingId, movedAt, { spaces: gone, locked: true });
  };
  const outside = [...new Set(call.payload.attendees.filter((a) => a.external).map((a) => a.email))].slice(0, 100);
  // A phone call's other party is the Fennec contact Cape holds them as: never a guess between two, never a number.
  const contactIds = call.payload.phone?.contactId ? [call.payload.phone.contactId] : [];
  if (outside.length || contactIds.length) {
    const place = deps.place ?? placeContacts;
    const placed = contactIds.length ? await place(organisationId, outside, { contactIds }) : await place(organisationId, outside);
    // Not paired yet is asked about again too, so a Fennec paired later (a restart, no event) places the call.
    if (!placed.ok) {
      if (placed.why === "not_configured") return waitHere("fennec", RETRY_NO_CLIENT_MS);
      return wait(db, organisationId, meetingId, "fennec-unreachable", RETRY_UNREACHABLE_MS, now, options.waitingDays, null, options.makeSpaces);
    }
    if (!placed.answer.companies.length && !unmatched) {
      await leaveOthers([]);
      return waitHere("no-client", RETRY_NO_CLIENT_MS);
    }
    const type = await companyType(db, organisationId);
    for (const company of placed.answer.companies) {
      const [space] = type
        ? await db
            .select({ id: spaces.id })
            .from(spaces)
            .where(and(eq(spaces.organisationId, organisationId), eq(spaces.typeId, type.id), eq(spaces.linkedRecordId, company.id)))
        : [];
      const place = { company: { id: company.id, name: company.name }, deal: company.deal };
      if (space) await aim(space.id, place);
      else if (!options.makeSpaces) noSpace.push(place.company);
      else {
        const got = await spaceForCompany(db, organisationId, place.company, viewer, meetingId, now);
        if (got.ok) await aim(got.spaceId, place);
        else refused.push({ company: place.company, why: got.why, lasting: LASTING_REFUSALS.has(got.why), ...(got.spaceId ? { spaceId: got.spaceId } : {}) });
      }
    }
    // Every space of a company Fennec names keeps the call, filed there now or not (narrowed, switched off).
    await leaveOthers([...targets.map((t) => t.spaceId), ...notFiled.map((n) => n.spaceId), ...refused.flatMap((r) => (r.spaceId ? [r.spaceId] : []))]);
  } else if (!unmatched) {
    return waitHere("no-client", null);
  }
  // No company it could be filed with at all: the space for calls with no company, on the same terms as any other. A
  // company the brain was to give a space and could not yet is not "no company": the call waits, saying why; one that
  // will never be given one (`lasting`) is, as with `makeSpaces` off, so the call is not forgotten for it.
  if (!targets.length && !notFiled.length && refused.every((r) => r.lasting) && unmatched) await aim(unmatched, { company: null, deal: null });
  const unspaced = [...noSpace, ...refused.map((r) => r.company)];
  // Read when it waits: the run below adds the spaces it could not file in.
  const waitingOn = (): BrainCallWaitingOn | null => {
    const blocked = [...notFiled.map((n) => n.spaceId), ...refused.flatMap((r) => (r.spaceId ? [r.spaceId] : []))];
    return unspaced.length || blocked.length ? { ...(unspaced.length ? { companies: unspaced.slice(0, 20) } : {}), ...(blocked.length ? { spaces: [...new Set(blocked)] } : {}) } : null;
  };
  const why = () => notFiled[0]?.why ?? refused[0]?.why ?? "no-client-space";
  // A phone call that ended before the moment was on everywhere it would go can be filed only once Fennec
  // places it elsewhere, so it is asked about daily, not every six hours. Not while it also waits for a
  // company with no space: with `makeSpaces` off, only the six-hour retry files it there.
  const endedBefore = notFiled.length > 0 && !refused.length && !noSpace.length && notFiled.every((n) => n.why === "ended-before-on");
  if (!targets.length) return waitHere(why(), endedBefore ? RETRY_EMPTY_MS : RETRY_NO_CLIENT_MS, waitingOn());

  const slot = `${meetingId}:${callSlot(call.contentHash!, call.shared)}`;
  const runFor = (s: string) => beginRun(db, { organisationId, capability: "listen", slot: s, actorId: identity.userId, spaceId: targets.length === 1 ? targets[0]!.spaceId : null, cap: listen.cap });
  // The same notes need a run of their own where a new space takes the call (keyed by the spaces and the
  // move), and where a phone call went back to waiting after it was filed (keyed by its forget date), or the
  // finished run would stop it being filed again.
  const again = phone && call.status === "waiting" ? `:again:${(call.forgetAt ?? now).toISOString()}` : "";
  let run = await runFor(slot);
  if (!run && (call.status === "placed" || again) && (options.makeSpaces || phone)) {
    const on = await db.select({ spaceId: brainCallPages.spaceId, hash: brainCallPages.filedHash }).from(brainCallPages).where(and(eq(brainCallPages.organisationId, organisationId), eq(brainCallPages.meetingId, meetingId)));
    if (targets.some((t) => !on.some((r) => r.spaceId === t.spaceId && r.hash === call.contentHash))) {
      run = await runFor(`${slot}:in:${createHash("sha256").update(targets.map((t) => t.spaceId).sort().join(",")).digest("hex").slice(0, 16)}${movedAt ? `:moved:${movedAt}` : ""}${again}`);
    }
  }
  if (!run) return { status: "skipped", why: "ran" };
  const filed: string[] = [];
  let stopped: RunStopped | null = null;
  try {
    for (const target of targets) {
      const why = await fileOne(db, run, identity, meetingId, call.payload, call.contentHash!, target, options.folder, { on: options.makeSpaces, before: deps.beforeMove });
      if (why) notFiled.push({ spaceId: target.spaceId, why });
      else filed.push(target.spaceId);
    }
  } catch (err) {
    if (!(err instanceof RunStopped)) {
      await finishRun(db, run, "failed", "error");
      throw err;
    }
    stopped = err;
  }
  // Placed once it is on any page, so a later push or a deletion finds those pages (a waiting call is forgotten).
  if (filed.length) {
    // The companies still without a space stay with it while `makeSpaces` is on: a space linked to one later
    // files the call there too. Off, nothing is kept, as before.
    const still = options.makeSpaces && unspaced.length ? { companies: unspaced.slice(0, 20) } : null;
    // A phone call keeps its words from here on, the ones it was filed with: never before it is placed.
    const words = phone ? { payload: call.payload, contentHash: call.contentHash, emittedAt: call.emittedAt, receivedAt: call.receivedAt } : {};
    await db
      .update(brainCalls)
      .set({ status: "placed", waitingFor: null, waitingOn: still, placeAfter: null, forgetAt: null, ...words })
      .where(and(eq(brainCalls.organisationId, organisationId), eq(brainCalls.meetingId, meetingId), eq(brainCalls.contentHash, held!)));
    await finishRun(db, run, stopped ? "stopped" : "done", stopped?.reason ?? null);
    // H6: each space the call is now on refreshes its overview page, where that part runs (a job, never this run).
    for (const spaceId of filed) await queuePage(db, organisationId, spaceId, "call", { now, env: e });
  } else {
    await waitHere(why(), RETRY_NO_CLIENT_MS, waitingOn());
    await finishRun(db, run, stopped ? "stopped" : "failed", stopped?.reason ?? "nothing-filed");
  }
  return { status: "filed", runId: run.id, spaces: filed, notFiled };
}

type CallRow = typeof brainCalls.$inferSelect;

/**
 * A phone call read from Cape before it is filed, whatever the switches say.
 * - Gone from Cape: withdrawn and forgotten as a deletion is, never back. One Cape has emptied is not
 * gone: its pages are forgotten and it waits with its facts.
 * - Notes still being written, or Cape not answering: a call not filed yet waits, and a filed one is left
 * as it is.
 * - Nothing to say: never filed; asked again within its days.
 * Only a filed call's row takes Cape's words here; one not filed yet keeps the event's facts and takes the
 * words when it is placed (fileLocked).
 */
async function readFromCape(
  db: Db,
  call: CallRow,
  deps: CapeDeps,
  now: Date,
  waitHere: (why: string, retryMs: number | null) => Promise<FileOutcome>,
): Promise<{ call: CallRow; held: string | null } | FileOutcome> {
  const theCall = and(eq(brainCalls.organisationId, call.organisationId), eq(brainCalls.meetingId, call.meetingId));
  const filed = call.status === "placed" && !!call.payload;
  const got = await readCapeCall(call.organisationId, capeCallId(call.meetingId), deps);
  // Each failure waits under its own reason, so the screen says which (CAPE_WORDS): a secret that differs on the two
  // sides is not a Cape that is down.
  if (!got.ok) return filed ? { status: "skipped", why: `cape-${got.why}` } : waitHere(got.why === "not_configured" ? "cape" : `cape-${got.why}`, RETRY_UNREACHABLE_MS);
  if (!got.answer.found) {
    await db.transaction((tx) => withdrawCall(tx, call.organisationId, call.meetingId, now));
    return { status: "skipped", why: "gone" };
  }
  if (!got.answer.call.settled) return filed ? { status: "skipped", why: "cape-writing" } : waitHere("cape-writing", RETRY_WRITING_MS);
  if (!saysAnything(got.answer.call)) {
    // Filed, and empty now: its pages go as a deletion's do (./forget.ts), and it waits with its facts to be filed again
    // when words return. Never withdrawn for it: only Cape's deletion, or Cape not having the call, does that.
    if (filed) await forgetCall(db, call.organisationId, call.meetingId, now.toISOString(), { locked: true });
    return waitHere("cape-empty", RETRY_EMPTY_MS);
  }
  const payload = capePayload(got.answer.call, got.origin);
  const contentHash = hashOf(payload);
  if (contentHash === call.contentHash) {
    await db.update(brainCalls).set({ receivedAt: now }).where(theCall);
    return { call: { ...call, receivedAt: now }, held: call.contentHash };
  }
  // `emitted_at` stays the call's end as its event said (./moments/cape.ts): what a space's moments switch is held to.
  if (filed) await db.update(brainCalls).set({ payload, contentHash, receivedAt: now }).where(theCall);
  return { call: { ...call, payload, contentHash, receivedAt: now }, held: filed ? contentHash : call.contentHash };
}

/** Whether a phone call has anything for a page to say beyond its facts: the agent's note, Cape's summary or follow-up. */
const saysAnything = (c: CapeCall) => !!c.note || c.summary.length > 0 || !!c.followUp;

/**
 * With AI off in Arctic a call arrives with facts alone, and a page of those would be empty yet still
 * refresh its client's overview.
 */
export const arcticSaysAnything = (c: Pick<BrainCallPayload, "summary" | "notes">): boolean =>
  !!c.notes?.trim() || (!!c.summary && (!!c.summary.tldr.trim() || c.summary.decisions.length > 0 || c.summary.actionItems.length > 0 || c.summary.topics.length > 0));

type Identity = Extract<Awaited<ReturnType<typeof brainIdentity>>, { ok: true }>;

/** The live page with this key in the space, or null. */
async function keyed(db: Db, spaceId: string, key: string): Promise<{ id: string } | null> {
  const [row] = await db.select({ id: pages.id }).from(pages).where(and(eq(pages.spaceId, spaceId), eq(pages.key, key), isNull(pages.trashedAt)));
  return row ?? null;
}

async function folderIn(db: Db, run: Run, identity: Identity, spaceId: string, title: string, mayWrite: boolean, text: string, note = NOTE): Promise<string | null> {
  const found = await keyed(db, spaceId, CALLS_FOLDER_KEY);
  if (found || !mayWrite) return found?.id ?? null;
  await nextStep(db, run);
  try {
    const made = await createDocPage({ actor: identity.actor, viewer: identity.viewer, spaceId, parentId: null, title, markdown: text, idempotencyKey: `${run.id}:${spaceId}:folder`, mcpSessionId: run.id, note, pageKey: CALLS_FOLDER_KEY });
    if (!made.ok) return null;
    await recordItem(db, run, { kind: "version", spaceId, pageId: made.pageId, content: text });
    return made.pageId;
  } catch (err) {
    if (err instanceof KeyTakenError) return (await keyed(db, spaceId, CALLS_FOLDER_KEY))?.id ?? null;
    throw err;
  }
}

async function versionMarkdown(db: Db, pageId: string, number: number): Promise<string | null> {
  const [v] = await db.select({ markdown: versions.markdown }).from(versions).where(and(eq(versions.pageId, pageId), eq(versions.number, number)));
  return v?.markdown ?? null;
}

/** Files the call in one space; answers why it did not, or null when it did. */
async function fileOne(db: Db, run: Run, identity: Identity, meetingId: string, call: BrainCallPayload, hash: string, target: Target, folderTitle: string, move: { on: boolean; before?: (pageId: string) => Promise<void> }): Promise<string | null> {
  const { organisationId } = run;
  const { spaceId } = target;
  // As the agent may (./may-file.ts): a version only where it can edit, else a proposed page where it may suggest.
  const how = await brainFiling(db, identity.viewer, spaceId);
  if (how !== "version" && how !== "proposal") return how;
  // Its page in the space for calls with no company comes here, where the brain may write (`makeSpaces` on only).
  // One that could not be moved (the agent only reads there) and is nothing but the brain's own goes to that space's
  // trash once the call is filed here (`retireCopy`); one a person changed stays, and this page links to it.
  let copy: Copy | null = null;
  if (move.on && how === "version" && target.place.company) {
    await moveFromNoCompany(db, run, identity, meetingId, target, folderTitle, move.before);
    copy = await earlierCopy(db, organisationId, meetingId, spaceId, identity.userId);
  }
  const place: Placement = copy && !copy.own ? { ...target.place, earlier: copy.pageId } : target.place;
  const why = await fileAs(db, run, identity, meetingId, call, hash, { spaceId, place }, folderTitle, how, copy?.own ? COPY_NOTE : "");
  if (why === null && copy?.own) {
    const filedAs = await keyed(db, spaceId, callKey(meetingId));
    if (filedAs) await retireCopy(db, run, identity, copy, { meetingId, spaceId, pageId: filedAs.id });
  }
  return why;
}

async function fileAs(db: Db, run: Run, identity: Identity, meetingId: string, call: BrainCallPayload, hash: string, target: Target, folderTitle: string, how: "version" | "proposal", noteMore: string): Promise<string | null> {
  const { organisationId } = run;
  const { spaceId } = target;
  const markdown = renderCall(meetingId, call, target.place);
  const key = callKey(meetingId);
  const title = callTitle(call);
  const idempotencyKey = `${run.id}:${spaceId}`;
  const note = `${call.phone ? PHONE_NOTE : NOTE}${noteMore}`;
  const [prior] = await db.select().from(brainCallPages).where(and(eq(brainCallPages.organisationId, organisationId), eq(brainCallPages.meetingId, meetingId), eq(brainCallPages.spaceId, spaceId)));
  // Each filing remembers the brain's own text for the page (0100): what the next push is merged against.
  const record = async (set: { pageId?: string | null; pageProposalId?: string | null; filedVersion?: number | null }) => {
    const values = { companyId: target.place.company?.id ?? null, dealId: target.place.deal?.id ?? null, filedHash: hash, filedMarkdown: markdown, updatedAt: new Date(), ...set };
    await db.insert(brainCallPages).values({ organisationId, meetingId, spaceId, ...values }).onConflictDoUpdate({ target: [brainCallPages.organisationId, brainCallPages.meetingId, brainCallPages.spaceId], set: values });
  };

  const page = await keyed(db, spaceId, key);
  if (!page) {
    const parentId = await folderIn(db, run, identity, spaceId, folderTitle, how === "version", target.place.company ? (call.phone ? PHONE_FOLDER_TEXT : FOLDER_TEXT) : NO_COMPANY_FOLDER_TEXT, note);
    await nextStep(db, run);
    if (how === "version") {
      try {
        const made = await createDocPage({ actor: identity.actor, viewer: identity.viewer, spaceId, parentId, title, markdown, idempotencyKey, mcpSessionId: run.id, note, pageKey: key });
        if (!made.ok) return made.reason;
        await markUntrusted(db, { organisationId, pageId: made.pageId, version: made.version }, "transcript");
        await recordItem(db, run, { kind: "version", spaceId, pageId: made.pageId, content: markdown });
        await record({ pageId: made.pageId, pageProposalId: null, filedVersion: made.version });
        return null;
      } catch (err) {
        if (!(err instanceof KeyTakenError)) throw err;
        // Made meanwhile by a run for another push of the same call, which filed it: the next push updates it.
        return "busy";
      }
    }
    const proposed = await proposeNewPage({ actor: identity.actor, viewer: identity.viewer, spaceId, parentId, title, markdown, note, pageKey: key, idempotencyKey, mcpSessionId: run.id });
    if (!proposed.ok) return proposed.reason;
    await recordItem(db, run, { kind: "page-proposal", spaceId, proposalId: proposed.proposalId, content: markdown });
    await record({ pageId: null, pageProposalId: proposed.proposalId, filedVersion: null });
    return null;
  }

  // The page is there (what Arctic no longer holds already left it, `scrubFiled`): the new push goes onto it as it stands.
  const [latest] = await db.select({ number: versions.number, markdown: versions.markdown }).from(versions).where(eq(versions.pageId, page.id)).orderBy(desc(versions.number)).limit(1);
  if (!latest) return "no-version";
  const live = latest.markdown ?? "";
  const brain: Brain = { actorId: identity.userId, ids: await brainAgentIds(db, organisationId) };
  const filed = prior?.filedMarkdown ?? (await ownTextBefore(db, page.id, brain));
  const suggests = how === "proposal";
  // Where AI only suggests, the brain's own suggestion still waiting is what the page says once it is accepted: the
  // new push goes onto that, so what the waiting one would have brought is not lost when the newer one replaces it.
  const waiting = suggests ? await waitingSuggestion(db, page.id, identity.userId) : null;
  const onto = waiting ? await withSuggestion(db, page.id, live, waiting) : live;
  const next = refile(filed, onto, markdown);
  // What to save, and what to suggest: where the brain writes, the page takes every change that fits and a clash is
  // suggested beside it; where it only suggests, all of it is one suggestion.
  const save = suggests ? next.clashed ?? next.merged : next.merged;
  const suggestion = suggests ? null : next.clashed;

  let filedVersion = prior?.filedVersion ?? (prior?.pageProposalId ? 1 : null);
  let base = latest.number;
  const again = !!waiting && waiting.baseVersion === latest.number && same(waiting.markdown, save);
  if (!same(save, live) && !again) {
    await nextStep(db, run);
    const wrote = await writeOrPropose({ actor: identity.actor, organisationId, pageId: page.id, baseVersion: latest.number, markdown: save, channel: "mcp", idempotencyKey, mcpSessionId: run.id, note });
    if (!wrote.ok) return wrote.reason;
    if (wrote.outcome === "proposed") {
      await recordItem(db, run, { kind: "proposal", spaceId, pageId: page.id, proposalId: wrote.proposalId, content: save });
      await withdrawOlder(db, identity, organisationId, page.id, wrote.proposalId);
      await record({ pageId: page.id, filedVersion });
      return null;
    }
    // A clash with what a person is typing now is the write path's to show them: the version is saved all the same.
    if (wrote.outcome !== "unchanged") {
      await markUntrusted(db, { organisationId, pageId: page.id, version: wrote.version }, "transcript");
      await recordItem(db, run, { kind: "version", spaceId, pageId: page.id, content: save });
    }
    filedVersion = base = wrote.version;
  }
  if (suggestion !== null) {
    await nextStep(db, run);
    const proposed = await proposeEdit({ actor: identity.actor, organisationId, pageId: page.id, baseVersion: base, markdown: suggestion, note: CLASH_NOTE, idempotencyKey: `${idempotencyKey}:clash`, mcpSessionId: run.id });
    // Refused (the space takes no suggestion from the agent, say): the page still keeps the person's text, and the run says so.
    // Not remembered then, so the next try suggests it again.
    if (!proposed.ok && proposed.reason !== "no-change") return "person-edited";
    if (proposed.ok) {
      await recordItem(db, run, { kind: "proposal", spaceId, pageId: page.id, proposalId: proposed.proposalId, content: suggestion });
      await withdrawOlder(db, identity, organisationId, page.id, proposed.proposalId);
    }
  }
  await record({ pageId: page.id, filedVersion: filedVersion ?? latest.number });
  return null;
}

type Waiting = { id: string; baseVersion: number; markdown: string };

async function waitingSuggestion(db: Db, pageId: string, agentId: string): Promise<Waiting | null> {
  const [row] = await db
    .select({ id: proposals.id, baseVersion: proposals.baseVersion, markdown: proposals.markdown })
    .from(proposals)
    .where(and(eq(proposals.pageId, pageId), eq(proposals.proposerId, agentId), eq(proposals.status, "open")))
    .orderBy(desc(proposals.createdAt))
    .limit(1);
  return row?.markdown != null ? { id: row.id, baseVersion: row.baseVersion, markdown: row.markdown } : null;
}

/** The page as it would say with the waiting suggestion accepted: onto the page as it is now, where it moved on since. */
async function withSuggestion(db: Db, pageId: string, live: string, waiting: Waiting): Promise<string> {
  const base = await versionMarkdown(db, pageId, waiting.baseVersion);
  return base === null ? live : mergeBlocks(base, live, waiting.markdown).markdown;
}

/** Withdraws the brain's other suggestions waiting on the page once a newer one is filed, with their text (keep.ts' rule). */
async function withdrawOlder(db: Db, identity: Identity, organisationId: string, pageId: string, keep: string): Promise<void> {
  const open = await db.select({ id: proposals.id }).from(proposals).where(and(eq(proposals.pageId, pageId), eq(proposals.proposerId, identity.userId), eq(proposals.status, "open"), ne(proposals.id, keep)));
  for (const p of open) await withdrawProposal({ actor: identity.actor, organisationId, proposalId: p.id, dropText: true }, db);
}

type Copy = { spaceId: string; pageId: string; own: boolean };

/** Also says whether it is nothing but the brain's own (`onlyTheBrains`, the move's rule). */
async function earlierCopy(db: Db, organisationId: string, meetingId: string, targetSpaceId: string, agentId: string): Promise<Copy | null> {
  const [row] = await db
    .select()
    .from(brainCallPages)
    .where(and(eq(brainCallPages.organisationId, organisationId), eq(brainCallPages.meetingId, meetingId), isNull(brainCallPages.companyId), ne(brainCallPages.spaceId, targetSpaceId)));
  const pageId = row ? (row.pageId ?? (await acceptedPage(db, row.pageProposalId))) : null;
  if (!row || !pageId) return null;
  const [page] = await db.select(COPY_COLUMNS).from(pages).where(eq(pages.id, pageId));
  if (!page || page.trashedAt || page.spaceId !== row.spaceId) return null;
  return { spaceId: row.spaceId, pageId, own: await brainsToTrash(db, organisationId, page, { actorId: agentId, ids: new Set() }) };
}

/**
 * The move's rule (`onlyTheBrains`), and never shared or put in a room, even where that has since ended: a
 * person who shared a page once did something with it.
 */
async function brainsToTrash(db: DbOrTx, organisationId: string, page: Parameters<typeof onlyTheBrains>[2], brain: Brain): Promise<boolean> {
  if (!(await onlyTheBrains(db, organisationId, page, brain))) return false;
  const [shared] = await db.select({ id: shares.id }).from(shares).where(eq(shares.pageId, page.id)).limit(1);
  const [roomed] = await db.select({ id: roomItems.id }).from(roomItems).where(sql`${roomItems.pageId} = ${page.id} OR ${roomItems.lockedPageId} = ${page.id}`).limit(1);
  return !shared && !roomed;
}

const COPY_COLUMNS = { id: pages.id, spaceId: pages.spaceId, trashedAt: pages.trashedAt, aliases: pages.aliases, audience: pages.audience, confidential: pages.confidential, templateScope: pages.templateScope, renditionOf: pages.renditionOf };

/**
 * Takes the brain's earlier copy out of the space for calls with no company once the call is filed in its
 * company's space. Only a page that is nothing but the brain's own (`brainsToTrash`, asked again under the
 * page's lock) and not open in an editor. To the trash, never deleted.
 * A system act by this rule alone: the agent is given no right in that space. Its `brain_call_pages` row
 * stays, so a later redaction or deletion still reaches the copy in the trash. `revert_ai_session` does
 * not undo it.
 */
async function retireCopy(db: Db, run: Run, identity: Identity, copy: Copy, filed: { meetingId: string; spaceId: string; pageId: string }): Promise<void> {
  const { organisationId } = run;
  const brain: Brain = { actorId: identity.userId, ids: new Set() };
  const trashed = await withPageLock(db, copy.pageId, async (tx, state) => {
    if (state.state !== "idle") return false;
    const [now] = await tx.select(COPY_COLUMNS).from(pages).where(eq(pages.id, copy.pageId)).for("update");
    if (!now || now.trashedAt || now.spaceId !== copy.spaceId || !(await brainsToTrash(tx, organisationId, now, brain))) return false;
    await changeBy(tx, { id: identity.userId, via: "mcp", session: run.id });
    await tx.update(pages).set({ trashedAt: sql`now()` }).where(and(eq(pages.id, copy.pageId), isNull(pages.trashedAt)));
    await tx.insert(audit).values({
      id: newId("aud"),
      organisationId,
      actorId: identity.userId,
      action: "brain.call_copy_trashed",
      subjectKind: "page",
      subjectId: copy.pageId,
      reason: "The call was filed in its company's space; this earlier copy held nothing but the brain's own notes of it.",
      detail: { meetingId: filed.meetingId, spaceId: copy.spaceId, filedAs: filed.pageId, filedIn: filed.spaceId, runId: run.id },
    });
    return true;
  });
  if (trashed) await recordItem(db, run, { kind: "trash", spaceId: copy.spaceId, pageId: copy.pageId });
}

/**
 * Moves the call's page to its company's space, only when it holds nothing but the brain's own notes, so
 * the move shows the new space's readers nothing a copy filed there would not. That is: every version the
 * brain's own; no comment thread; no open proposal from anyone else; no share, share link or room pin (a
 * move revokes each); nothing a person did to the page or put under it; not open in an editor; and no page
 * for the call in the target yet. Anything else is left as it is, and the call gets its own page.
 * The move is the agent's own (`moveToSpace`), so it needs its right in the source space. A page only
 * proposed there is not moved: the proposal is withdrawn.
 */
async function moveFromNoCompany(db: Db, run: Run, identity: Identity, meetingId: string, target: Target, folderTitle: string, beforeMove?: (pageId: string) => Promise<void>): Promise<void> {
  const { organisationId } = run;
  const key = callKey(meetingId);
  const [row] = await db
    .select()
    .from(brainCallPages)
    .where(and(eq(brainCallPages.organisationId, organisationId), eq(brainCallPages.meetingId, meetingId), isNull(brainCallPages.companyId), ne(brainCallPages.spaceId, target.spaceId)));
  if (!row) return;
  // Only proposed there, and nobody has taken it yet: the brain withdraws its own proposed page, with its text, so a
  // person accepting it later cannot make the call a second page. Nothing of a person's is in it.
  if (!row.pageId && row.pageProposalId) {
    const withdrawn = await db
      .update(pageProposals)
      .set({ status: "withdrawn", markdown: null, decidedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(pageProposals.id, row.pageProposalId), eq(pageProposals.status, "open")))
      .returning({ id: pageProposals.id });
    if (withdrawn.length) {
      await db.delete(brainCallPages).where(and(eq(brainCallPages.organisationId, organisationId), eq(brainCallPages.meetingId, meetingId), eq(brainCallPages.spaceId, row.spaceId)));
      await recordItem(db, run, { kind: "purge", spaceId: row.spaceId, proposalId: row.pageProposalId });
      return;
    }
  }
  if (await keyed(db, target.spaceId, key)) return;
  // A proposed page a person accepted became the page: the brain's own all the same (lib/brain/whose.ts).
  const rowPageId = row.pageId ?? (await acceptedPage(db, row.pageProposalId));
  if (!rowPageId) return;
  const [there] = await db.select({ spaceId: brainCallPages.spaceId }).from(brainCallPages).where(and(eq(brainCallPages.organisationId, organisationId), eq(brainCallPages.meetingId, meetingId), eq(brainCallPages.spaceId, target.spaceId)));
  if (there) return;
  const [page] = await db
    .select({ id: pages.id, spaceId: pages.spaceId, trashedAt: pages.trashedAt, aliases: pages.aliases, audience: pages.audience, confidential: pages.confidential, templateScope: pages.templateScope, renditionOf: pages.renditionOf })
    .from(pages)
    .where(eq(pages.id, rowPageId));
  if (!page || page.trashedAt) return;
  // Only the agent named now, as before: an earlier agent's page stays where it is.
  const brain: Brain = { actorId: identity.userId, ids: new Set() };
  if (!(await onlyTheBrains(db, organisationId, page, brain))) return;
  if (page.spaceId !== target.spaceId) {
    await beforeMove?.(page.id);
    // Asked again under the move's lock, so nothing lands on the page between the check and the move: the page lock
    // holds off a comment or a proposal (both take it), and the page's row, locked for update, holds off a share or a
    // room pin (their rows reference it) and a person's rename or move. Changed meanwhile, the page stays.
    const stillOnly = async (tx: Tx) => {
      const [now] = await tx
        .select({ id: pages.id, aliases: pages.aliases, audience: pages.audience, confidential: pages.confidential, templateScope: pages.templateScope, renditionOf: pages.renditionOf, trashedAt: pages.trashedAt })
        .from(pages)
        .where(eq(pages.id, page.id))
        .for("update");
      return !!now && !now.trashedAt && (await onlyTheBrains(tx, organisationId, now, brain));
    };
    const moved = await moveToSpace({ person: { ...identity.viewer, ...identity.actor }, pageId: page.id, spaceId: target.spaceId, withHistory: true, waitMs: 0, by: { id: identity.userId, via: "mcp", session: run.id }, precondition: stillOnly }, db);
    if (!moved.ok) { console.log('DBG move', JSON.stringify(moved)); return; }
  }
  // The key first: should it not take, the row still names the page, so a redaction or a deletion still finds it.
  if (!(await writePageKey(db, { id: page.id, spaceId: target.spaceId }, key)).ok) return;
  await db
    .update(brainCallPages)
    .set({ spaceId: target.spaceId, pageId: page.id, companyId: target.place.company?.id ?? null, dealId: target.place.deal?.id ?? null, updatedAt: new Date() })
    .where(and(eq(brainCallPages.organisationId, organisationId), eq(brainCallPages.meetingId, meetingId), eq(brainCallPages.spaceId, row.spaceId)));
  const folder = await folderIn(db, run, identity, target.spaceId, folderTitle, true, FOLDER_TEXT);
  if (folder) await movePage(db, identity.viewer, page.id, { parentId: folder });
}

/** Whether the page holds the brain's notes of the call and nothing anyone else wrote, said, shared or did to it (above). */
async function onlyTheBrains(
  db: DbOrTx,
  organisationId: string,
  page: { id: string; aliases: string[]; audience: string | null; confidential: boolean | null; templateScope: string | null; renditionOf: string | null },
  brain: Brain,
): Promise<boolean> {
  const agentId = brain.actorId;
  if (page.aliases.length || page.audience !== null || page.confidential !== null || page.templateScope !== null || page.renditionOf !== null) return false;
  // Every version the brain's own (lib/brain/whose.ts): its agent's alone, or its proposal a person accepted as it was.
  const written = await db.select({ number: versions.number, authorIds: versions.authorIds }).from(versions).where(eq(versions.pageId, page.id));
  const from = await fromBrainProposals(db, page.id, brain);
  if (!written.length || written.some((v) => !brainsOwn(v, from, brain))) return false;
  const [under] = await db.select({ id: pages.id }).from(pages).where(and(eq(pages.parentId, page.id), isNull(pages.trashedAt))).limit(1);
  if (under) return false;
  const [thread] = await db.select({ id: commentThreads.id }).from(commentThreads).where(and(eq(commentThreads.organisationId, organisationId), eq(commentThreads.pageId, page.id))).limit(1);
  if (thread) return false;
  const [proposed] = await db
    .select({ id: proposals.id })
    .from(proposals)
    .where(and(eq(proposals.organisationId, organisationId), eq(proposals.pageId, page.id), eq(proposals.status, "open"), ne(proposals.proposerId, agentId)))
    .limit(1);
  if (proposed) return false;
  if ((await sharesOn(db, [page.id])).length) return false;
  // What anyone else did to the page: a version that is the brain's own all the same (its proposal a person accepted
  // as it was, which the feed signs with both) is no one else's doing.
  const touched = await db
    .select({ change: pageChanges.change, version: pageChanges.version })
    .from(pageChanges)
    .where(and(eq(pageChanges.organisationId, organisationId), eq(pageChanges.pageId, page.id), sql`NOT (${pageChanges.actorIds} <@ ARRAY[${agentId}]::text[])`));
  return touched.every((t) => (t.change === "created" || t.change === "edited") && t.version !== null && from.asProposed.has(t.version));
}

async function callPages(db: Db, organisationId: string, meetingId: string) {
  return db.select().from(brainCallPages).where(and(eq(brainCallPages.organisationId, organisationId), eq(brainCallPages.meetingId, meetingId)));
}

