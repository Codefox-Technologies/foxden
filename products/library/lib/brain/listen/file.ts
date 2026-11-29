/**
 * Filing a call (B2): the listener's job, run for each new push Arctic sends.
 *
 * 1. **Runs only where it may:** call notes switched on for the organisation and the space, and an identity to act as
 *    (lib/brain/identity.ts). Without one the call waits, and is filed once there is one, within its days.
 *    **A phone call from Cape** (H14, `cape:<id>`, ./cape.ts) is read from Cape first, every time, whatever the
 *    switches say (Cape is the state; its `cape.call.ended` was only a hint): one Cape no longer has for the
 *    organisation is withdrawn and forgotten as a deletion is; one whose notes Cape is still writing waits for them;
 *    otherwise what Cape answers now is what is filed, so what Cape took back leaves the page (step 4). It is held as
 *    not shared with the organisation (Cape has no such notion), so it never goes to the space for calls with no
 *    company, and it is filed only while the "Phone calls filed" moment is on as well, and not in a space whose
 *    managers switched moments off. Its other party is placed by the Fennec contact Cape holds them as.
 * 2. **Placed by Fennec.** The outside people on the call are asked of Fennec (`library.contacts.place`): the
 *    companies it files them under, each with its open deal. Each company's client space (the space type linked to
 *    Fennec companies, by `linked_record_id`) gets the call, if the identity can open it and its managers have not
 *    switched call notes off there. Without Fennec, or with no company, the call waits.
 *    **With no company** (nobody from outside on it, or nobody Fennec files under a company with a space here), a call
 *    shared with the organisation goes to the space an admin named for such calls (`unmatchedSpaceId`, H3), on the
 *    same terms; with none named it waits, as before. A call not shared with the organisation never goes there, and
 *    leaves it if it was filed there while it was shared. What a waiting call waits on (a company with no space, a
 *    space the brain may not file in) is kept with it (`waiting_on`), for the Brain screen to say.
 *    **A company with no space** (H3b), only where an admin switched `makeSpaces` on (off, everything here is as it
 *    was before H3b): it is given one first (./company-space.ts: once, ever, as Fennec's own are made, never over a
 *    person's unlink, only where the brain can file in it), and the call is filed there. Where none can be, the call
 *    waits saying why; where none ever will be (`LASTING_REFUSALS`), a call shared with the organisation goes to the
 *    space for calls with no company as it would with the option off. Companies still without a space stay in
 *    `waiting_on` on a placed call too, so a space linked to one later (./awaiting.ts) files the call there within
 *    the hour. **Moved, not copied**, by `moveFromNoCompany`'s rule; otherwise the original stays and the call gets a
 *    page of its own in its company's space.
 * 3. **One page per call and space,** keyed (`calls/arctic-…`, 0047), so a later push updates it and never makes a
 *    second, under the space's "Calls" folder (keyed too, so a person may rename it). It is written as the identity,
 *    on channel `mcp`, under the run's session, through the functions MCP's own tools call: a version where AI
 *    writes there and the identity can edit, a proposed page (0060) or a proposal where it may only suggest, nothing
 *    where it may do neither (./may-file.ts, the rule describe_library's `new_pages` says). Every version is marked as outside text (`untrusted_source: transcript`, 0050).
 * 4. **A later push keeps what Arctic keeps.** First, whatever the switches say, a line the brain last filed that the
 *    new push does not carry (an Arctic owner redacted it, or the notes were written again) is purged from every
 *    version, proposal and index entry (./scrub.ts); then what changed between the brain's own last text for the page
 *    (`filed_markdown`, 0100) and its new one is applied to the page as it stands (`refile`), so the brain's parts
 *    update and everything a person wrote stays where it is. Where a person changed the very passage Arctic changed,
 *    theirs stays and the brain's new text for it is a suggestion on the page.
 *
 * Capped per run: each page written is a step (lib/brain/runs.ts).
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
  /** Fennec's answer to where a call belongs (a phone call's other party by Fennec contact, H14); a test passes its own. */
  place?: (organisationId: string, emails: string[], opts?: { contactIds?: string[] }) => Promise<Looked<FennecPlacementAnswer>>;
  /** How Cape is reached for a phone call (H14); a test passes its own fetch. */
  capeFetch?: typeof fetch;
  now?: Date;
  /** A test's seam: runs after the move's first check of a call page and before the move itself (`moveFromNoCompany`). */
  beforeMove?: (pageId: string) => Promise<void>;
}

export type FileOutcome =
  | { status: "filed"; runId: string; spaces: string[]; notFiled: Array<{ spaceId: string; why: string }> }
  | { status: "waiting"; waitingFor: string }
  | { status: "skipped"; why: string };

/** How long a call waits to be asked about again: Fennec unreachable, and Fennec knowing nobody on it yet. */
const RETRY_UNREACHABLE_MS = 60 * 60_000;
const RETRY_NO_CLIENT_MS = 6 * 60 * 60_000;
/** A phone call whose notes Cape is still writing (H14) is asked about again by the next hourly sweep after this. */
const RETRY_WRITING_MS = 15 * 60_000;
/**
 * A phone call with nothing written (H14: an unanswered dial, a missed call, one emptied for now) is asked about again
 * once a day within its days: most never gain a word, and each ask is a read of Cape and a row in its access log. What
 * Library hears cannot tell a call that never connected from one a voicemail's summary may still reach (the event's
 * length counts the ringing, and the read's outcome is the agent's wrap-up), so every such call is asked daily.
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
  // A placed call asked about again for its company's space (H3b) that Fennec did not answer keeps its next try.
  if (placedRetry && placeAfter) await db.update(brainCalls).set({ placeAfter }).where(and(theCall, eq(brainCalls.status, "placed")));
  // A placed call left on no page (taken out of the space for calls with no company, and nowhere else to go) waits
  // again, asked about and forgotten after its days like any waiting call (H3): never `placed` with nothing.
  const [back] = await db
    .update(brainCalls)
    .set({ status: "waiting", waitingFor, waitingOn, placeAfter, forgetAt: new Date(now.getTime() + waitingDays * 86_400_000) })
    .where(and(theCall, eq(brainCalls.status, "placed"), sql`NOT EXISTS (SELECT 1 FROM ${brainCallPages} WHERE ${brainCallPages.organisationId} = ${organisationId} AND ${brainCallPages.meetingId} = ${meetingId})`))
    .returning({ payload: brainCalls.payload });
  // A phone call on no page holds its facts again, never its words (H14, ./cape.ts `capeFacts`).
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
  // A phone call (H14) is read from Cape before anything else, whatever the switches say: Cape is the state.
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
  // to shared calls only): withdrawn and forgotten here, never filed (H3). A phone call is never shared, and is asked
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
  if (!identity.ok) return waitHere("identity", null);
  // Where a call with no company goes: only one shared with the organisation, and only where an admin named a space.
  const unmatched = call.shared ? options.unmatchedSpaceId : null;

  const notFiled: Array<{ spaceId: string; why: string }> = [];
  const targets: Target[] = [];
  /** Companies Fennec named that have no space here: what would place the call. */
  const noSpace: Array<{ id: string; name: string }> = [];
  /** Companies the brain could not give a space (H3b), and why, and whether a later try could (`lasting`: never). */
  const refused: Array<{ company: { id: string; name: string }; why: string; spaceId?: string; lasting: boolean }> = [];
  const viewer = identity.viewer;
  const aim = async (spaceId: string, place: Placement) => {
    if (!(await getSpace(db, viewer, { id: spaceId }))) notFiled.push({ spaceId, why: "narrowed" });
    else if (await whyOff(db, organisationId, "listen", spaceId, e)) notFiled.push({ spaceId, why: "space-off" });
    else if (phone && (await whyOff(db, organisationId, "moments", spaceId, e))) notFiled.push({ spaceId, why: "space-off" });
    else if (phone && (await endedBeforeOn(spaceId))) notFiled.push({ spaceId, why: "ended-before-on" });
    else targets.push({ spaceId, place });
  };
  // A phone call is filed in a space only when it ended (its event's time, `emitted_at`) after the moment was last
  // switched on there, by the organisation or the space's managers (`momentOnSince`), as the other two moments are: a
  // call that ended while a space had moments off is not filed there once they are back on. A call already on a page
  // there is kept current whatever the switch did since.
  let filedIn: Set<string> | null = null;
  const endedBeforeOn = async (spaceId: string) => {
    filedIn ??= new Set((await callPages(db, organisationId, meetingId)).map((r) => r.spaceId));
    if (filedIn.has(spaceId)) return false;
    const since = await momentOnSince(db, organisationId, "cape-calls", spaceId);
    return !since || call.emittedAt <= since;
  };
  // A phone call whose other party Fennec, answering, now files elsewhere (H14 review): its pages in spaces Fennec no
  // longer places it in are forgotten as a deletion forgets them (./forget.ts: the brain's lines purged from every
  // version, a briefing and the client page; a page only the brain wrote trashed; a proposed page withdrawn), and it is
  // filed where Fennec says now. Never on Fennec not answering. An Arctic call is not moved here.
  let movedAt: string | null = null;
  const leaveOthers = async (keep: string[]) => {
    if (!phone) return;
    const gone = (await callPages(db, organisationId, meetingId)).map((r) => r.spaceId).filter((id) => !keep.includes(id));
    if (!gone.length) return;
    movedAt = now.toISOString();
    await forgetCall(db, organisationId, meetingId, movedAt, { spaces: gone, locked: true });
  };
  const outside = [...new Set(call.payload.attendees.filter((a) => a.external).map((a) => a.email))].slice(0, 100);
  // A phone call's other party is the Fennec contact Cape holds them as (H14): never a guess between two, never a number.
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
  // will never be given one (`lasting`) is, as with `makeSpaces` off, so the call is not forgotten for it (H3b).
  if (!targets.length && !notFiled.length && refused.every((r) => r.lasting) && unmatched) await aim(unmatched, { company: null, deal: null });
  const unspaced = [...noSpace, ...refused.map((r) => r.company)];
  // Read when it waits: the run below adds the spaces it could not file in.
  const waitingOn = (): BrainCallWaitingOn | null => {
    const blocked = [...notFiled.map((n) => n.spaceId), ...refused.flatMap((r) => (r.spaceId ? [r.spaceId] : []))];
    return unspaced.length || blocked.length ? { ...(unspaced.length ? { companies: unspaced.slice(0, 20) } : {}), ...(blocked.length ? { spaces: [...new Set(blocked)] } : {}) } : null;
  };
  const why = () => notFiled[0]?.why ?? refused[0]?.why ?? "no-client-space";
  // A phone call that ended before the moment was on in every space it would go to can be filed only once Fennec places
  // it elsewhere: asked again once a day, as a call with nothing to say is (`RETRY_EMPTY_MS`), never every six hours.
  // Not while it also waits for a company with no space: with `makeSpaces` off a space linked later asks nothing
  // (./awaiting.ts), so the six-hour retry is what files it there.
  const endedBefore = notFiled.length > 0 && !refused.length && !noSpace.length && notFiled.every((n) => n.why === "ended-before-on");
  if (!targets.length) return waitHere(why(), endedBefore ? RETRY_EMPTY_MS : RETRY_NO_CLIENT_MS, waitingOn());

  const slot = `${meetingId}:${callSlot(call.contentHash!, call.shared)}`;
  const runFor = (s: string) => beginRun(db, { organisationId, capability: "listen", slot: s, actorId: identity.userId, spaceId: targets.length === 1 ? targets[0]!.spaceId : null, cap: listen.cap });
  // A placed call asked about again with the same notes, where a space it is not yet on with them takes it (its
  // company was given a space since, H3b; a phone call's other party filed under another client, above): a run of its
  // own, keyed by the spaces it goes to (and the move, so a call moved back and forth is filed each time), so each set
  // runs once.
  // A phone call back to waiting after it was filed (its pages forgotten: Fennec named no client for a while, its
  // space unlinked, a move to a space it could not file in yet, Cape's notes empty for a while) has a finished run for
  // these very notes: the episode it waits in (its forget date, set when it went back) keys a run of its own, so it is
  // filed again.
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
    // The companies still without a space stay with it while `makeSpaces` is on (H3b): a space linked to one later
    // files the call there too. Off, nothing is kept, as before.
    const still = options.makeSpaces && unspaced.length ? { companies: unspaced.slice(0, 20) } : null;
    // A phone call keeps its words from here on, the ones it was filed with (H14): never before it is placed.
    const words = phone ? { payload: call.payload, contentHash: call.contentHash, emittedAt: call.emittedAt, receivedAt: call.receivedAt } : {};
    await db
      .update(brainCalls)
      .set({ status: "placed", waitingFor: null, waitingOn: still, placeAfter: null, forgetAt: null, ...words })
      .where(and(eq(brainCalls.organisationId, organisationId), eq(brainCalls.meetingId, meetingId), eq(brainCalls.contentHash, held!)));
    await finishRun(db, run, stopped ? "stopped" : "done", stopped?.reason ?? null);
    // H6: each space the call is now on refreshes its overview page, where that part runs (a job, never this run).
    for (const spaceId of filed) await queuePage(db, organisationId, spaceId, "call", { now, env: e });
  } else {
    // Filed nowhere (every space lets AI only read, say): it waits, and the next attempt takes this run over.
    await waitHere(why(), RETRY_NO_CLIENT_MS, waitingOn());
    await finishRun(db, run, stopped ? "stopped" : "failed", stopped?.reason ?? "nothing-filed");
  }
  return { status: "filed", runId: run.id, spaces: filed, notFiled };
}

type CallRow = typeof brainCalls.$inferSelect;

/**
 * A phone call read from Cape before it is filed (H14; ./cape.ts), whatever the switches say: what Cape answers now is
 * what the page is made of, and the row is brought to it (a new content hash is a new filing, and what Cape took back
 * leaves the page, `scrubFiled`).
 *
 * - **Gone from Cape** for the organisation (deleted, or no longer its): withdrawn, and forgotten by its job exactly as
 *   a deletion is (./forget.ts). Never filed, never back. A filed call Cape has **emptied** (its note, summary and
 *   follow-up all gone: a retried transcript whose summary is still coming, a wrap-up saved again without its note) is
 *   not gone: its pages are forgotten and it waits with its facts, filed again when words return (retention's emptying
 *   comes as `cape.call.deleted`).
 * - **Notes still being written** (the wrap-up, the recording or its summary): a call not filed yet waits for them,
 *   asked again by the hourly sweep; one already filed is left as it is until they are.
 * - **Nothing to say** (settled with no note, summary or follow-up: an outbound dial nobody answered, a missed call):
 *   never filed, as its page would say nothing and refresh its client's page for it, and a filed one leaves its pages
 *   (above). It waits, asked again within its days, so a note written later files it then.
 * - **Cape not answering**, or not paired: a call not filed yet waits saying so; one already filed is left as it is.
 *
 * Answers the call as it now reads, and the content the row holds (`held`), or the outcome when it is not to be filed
 * now. Only a filed call's row takes what Cape answers here (what Cape took back leaves it with the page); one not
 * filed yet keeps the event's facts, and takes the words only when it is placed (fileLocked).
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
 * Whether a meeting from Arctic has anything for a page to say beyond its facts: a summary line, a decision, an action
 * item, a topic or written notes. With AI off in Arctic its call arrives with none of them, and a page of facts alone
 * would be an empty page that still refreshes its client's overview.
 */
export const arcticSaysAnything = (c: Pick<BrainCallPayload, "summary" | "notes">): boolean =>
  !!c.notes?.trim() || (!!c.summary && (!!c.summary.tldr.trim() || c.summary.decisions.length > 0 || c.summary.actionItems.length > 0 || c.summary.topics.length > 0));

type Identity = Extract<Awaited<ReturnType<typeof brainIdentity>>, { ok: true }>;

/** The live page with this key in the space, or null. */
async function keyed(db: Db, spaceId: string, key: string): Promise<{ id: string } | null> {
  const [row] = await db.select({ id: pages.id }).from(pages).where(and(eq(pages.spaceId, spaceId), eq(pages.key, key), isNull(pages.trashedAt)));
  return row ?? null;
}

/** The space's calls folder: found by its key, or made where AI writes; null where AI only suggests and there is none. */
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
  // Its page in the space for calls with no company comes here, where the brain may write (H3b, `makeSpaces` on only).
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

/** The filing itself, once it is known how the agent may file there and what the page says of an earlier copy. */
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

/** The brain's newest suggestion still waiting on the page, with its text. */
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

/**
 * The call's page still in the space for calls with no company after the move was tried (the agent may not move it,
 * or it is not the brain's alone), and whether it is nothing but the brain's own (`onlyTheBrains`, the move's rule).
 */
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
 * Whether the brain may trash the page as its own: the move's rule (`onlyTheBrains`), and never shared or put in a room
 * at all, even where that has since ended (a purge withdraws a share pinned to a version it rewrites, and a person who
 * shared a page once did something with it).
 */
async function brainsToTrash(db: DbOrTx, organisationId: string, page: Parameters<typeof onlyTheBrains>[2], brain: Brain): Promise<boolean> {
  if (!(await onlyTheBrains(db, organisationId, page, brain))) return false;
  const [shared] = await db.select({ id: shares.id }).from(shares).where(eq(shares.pageId, page.id)).limit(1);
  const [roomed] = await db.select({ id: roomItems.id }).from(roomItems).where(sql`${roomItems.pageId} = ${page.id} OR ${roomItems.lockedPageId} = ${page.id}`).limit(1);
  return !shared && !roomed;
}

const COPY_COLUMNS = { id: pages.id, spaceId: pages.spaceId, trashedAt: pages.trashedAt, aliases: pages.aliases, audience: pages.audience, confidential: pages.confidential, templateScope: pages.templateScope, renditionOf: pages.renditionOf };

/**
 * The brain takes its own earlier copy of a call out of the space for calls with no company, once the call is filed in
 * its company's space (product owner): so a call is one page, where its client's readers look for it.
 *
 * - **Only a page that is nothing but the brain's own** (`onlyTheBrains`, asked again here under the page's lock with
 *   its row held): every version the brain's (its agent's alone, or its proposal a person accepted unchanged), no
 *   comment, no proposal of anyone else's, no share or room item now or ever (`brainsToTrash`), nothing a person did
 *   to it or put under it. Not one open in an editor. Any other page stays exactly as it is, and the company's page links to it (./render.ts).
 * - **To the trash, never deleted:** a person restores it for 30 days, and a restored page is a person's from then on.
 * - **A system act of the brain's own lane, by this rule alone,** as its purges and its withdrawn proposals are: the
 *   agent is given no right in that space and made no member of it, and nothing else is trashed this way. Signed in
 *   the changes feed as the agent, under the run's session, and audited (`brain.call_copy_trashed`) with the reason
 *   and the page the call is filed as instead.
 * - **Its row stays,** so a later redaction or deletion still reaches the copy in the trash (./scrub.ts, ./forget.ts).
 * - **Not undone by undoing the run:** `revert_ai_session` with the run's id takes back the page the run wrote and
 *   leaves this where it is, as it leaves a page moved; a person restores it from the trash.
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
 * The call's page in the space for calls with no company, moved to its company's space (H3b, `makeSpaces` on), by one
 * rule: only a page that holds nothing but the brain's own notes of the call, so the move shows the company space's
 * readers nothing a copy filed there would not (the source space's readers may be fewer than the target's: an admins'
 * space for internal meetings, an organisation-wide client space). That is: its `brain_call_pages` row with no company
 * (the page the brain filed, or the one a person accepted from its proposed page); every version the brain's own
 * (lib/brain/whose.ts: its agent's alone, or its proposal a person accepted as it was, which is not a person's edit);
 * no comment thread (a move with its history keeps every thread on the page); no open proposal from anyone else (one
 * is kept too); no share, share link or room pin (a move revokes each); nothing a person did to the page itself (no
 * rename, move, trash or restore in the changes feed by anyone else, and none of the page's own marks: an old title
 * kept as an alias, an audience, confidential, a template, a rendition); nothing a person put under it; not open in
 * an editor (the move waits for nobody); and the company's space has no page for the call yet. It moves with its
 * history (all of it the brain's), keeps its address, takes the call's key and goes under the space's calls folder;
 * its row follows it, so the filing that called this brings it up to date as it does any filed page. Anything else is
 * left exactly as it is, and the call gets its own page. The move is the agent's own (`moveToSpace`): where it cannot
 * edit in the space the page is in, the page stays there too.
 *
 * A page only proposed there that nobody has accepted yet is not moved: the brain withdraws its proposal, so the call
 * is one page, in its company's space.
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

/** The pages a call was filed on, for the forgetting job. */
export async function callPages(db: Db, organisationId: string, meetingId: string) {
  return db.select().from(brainCallPages).where(and(eq(brainCallPages.organisationId, organisationId), eq(brainCallPages.meetingId, meetingId)));
}

