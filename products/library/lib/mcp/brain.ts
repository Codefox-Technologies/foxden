/**
 * The brain over MCP (B1): its switches, its identity and its run log, read and changed through the
 * functions Settings, Brain uses (lib/brain/*), so the screen and an agent say and do the same.
 *
 * - `describe_brain`: read. Which parts are on for the organisation, and in one space; the identity the brain acts as;
 *   whether AI is on; for an admin, the calls waiting for a client and why.
 * - `set_brain`: an admin's switch for the organisation (on, a cap per run, a part's options, the identity), or a
 *   space's managers' switch in their space. An agent may only switch a part off in a space, and changes nothing for the
 *   organisation. A choice that lets more people read (every matched call, a space for a company with none, a deal's
 *   stage, a moment) a manager makes here as on screen (product owner), answered with who now reads what
 *   (`reads`). Audited, once per key.
 * - `brain_runs`: an admin's read of the run log: what each run read, made and spent (model calls and tokens; never a
 *   price), and what each of its questions to the model came to, with the titles of what they may open.
 * - `load_past_calls` (H3): an admin's count of the past calls Arctic would send (a dry run, the default), then their
 *   start, or a stop, as Settings, Brain does (lib/brain/listen/load.ts).
 * - `tend_space` (H9): an admin asks the gardener to tend one space now, outside its schedule (lib/brain/garden/now.ts).
 * - `refresh_overview` (H6): someone who edits a space for one outside party queues its overview page's next run, as
 *   the page's Refresh does (lib/brain/page/keep.ts `askForPage`); answered at once, never after a model call.
 */
import { and, count, eq } from "drizzle-orm";
import { LOAD_REASON_WORDS, LoadRefused, countPastCalls, latestLoad, startLoad, stopLoad, withoutSpaceWords, type LoadView } from "@/lib/brain/listen/load";
import { makeSpacesWords } from "@/lib/brain/listen/company-space";
import { waitingReasons } from "@/lib/brain/listen/waiting";
import { MOMENT_IDS, MOMENT_WIDENS, MOMENTS, momentOptions } from "@/lib/brain/moments/registry";
import { momentViews } from "@/lib/brain/moments/status";
import { aiStatus } from "@/lib/ai/status";
import { ensurePersonalSpace } from "@/lib/auth/provision";
import { IdentityRefused, IDENTITY_WORDS, namedIdentity, setBrainIdentity } from "@/lib/brain/identity";
import { reportReaders } from "@/lib/brain/report-readers";
import { tendNow, TEND_NOW_FLOOR_MS, type TendNow } from "@/lib/brain/garden/now";
import { listRuns, RUNS_MAX } from "@/lib/brain/runs";
import { askForPage } from "@/lib/brain/page/keep";
import { BRAIN_CAPABILITIES, BrainSettingRefused, brainWords, CALL_CHOICE_WORDS, CAPABILITIES, isCapability, listenOptions, MAX_RUN_CAP, OFF_WORDS, orgSwitches, pageOptions, partTitle, setOrgBrain, setSpaceBrain, STAGE_WORDS, UNMATCHED_WORDS, whyOff } from "@/lib/brain/settings";
import { adminConnected, arcticPeer, arcticSecret, env, fennecPeer } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { brainCalls, brainOrgSettings, users, type BrainCapability } from "@/lib/db/schema";
import { getSpace, NotFoundError } from "@/lib/spaces/access";
import { ADMIN_ONLY, appUrl, findSpace, int, iso, json, KEY_REFUSED, KEY_REUSED, keyDescription, keyOf, NOT_FOUND_SPACE, oncePerKey, refuse, viewerOf, WRITE, type Tool } from "./answer";

const CAPS = BRAIN_CAPABILITIES.map((c) => `"${c}"`).join(", ");
const PARTS = BRAIN_CAPABILITIES.map((c) => `${c} (${CAPABILITIES[c].name.toLowerCase()})`).join(", ");

export const describeBrainTool: Tool = {
  def: {
    name: "describe_brain",
    title: "Describe the brain",
    description:
      `Read only. The brain is the work Vulpes does on its own: ${PARTS}. For each part: on (the organisation's switch, a manager's), its cap (the most steps one run takes) and, with space, whether it runs there and why not (off_reason). ` +
      "Also the agent the brain acts as (identity; null with identity_words while none can act), whether AI is on, and for a manager calls: which calls arrive from Arctic (which, which_words, and arctic_holds: what Arctic last confirmed), the space for calls with no company (unmatched_space), whether a company with no space is given one (make_spaces, and make_spaces_words: what that does, who manages the new space and who will read the notes of a call filed there), the calls waiting and, in waiting_reasons, what each reason waits for, what would place it (fix: a setting, a pairing, a company with no space, a space the brain may not file in) and when its calls are forgotten, and the last load of past calls (load; load_offered while none was ever made). " +
      "Also moments (H11): each kind of suite event the brain acts on (a document signed in Corsac, a deal moving in Fennec, a phone call ending in Cape), with what it does, whether it is on (the moments part and the moment's own option; a new organisation starts with each on, one from before 17 Nov 2026 with each off until a manager chooses), and for a manager what it is waiting for (waiting_for, waiting_words: Admin not connected or not delivering, switched off, the other product not linked, another part it needs, such as the overview pages showing a deal's stage, no agent) and its last result, and withdrawals_waiting (a signed copy whose document went that could not be taken out yet, with what would let it). " +
      "For a manager, report_readers: the agents chosen to read the daily report (brain_report; grant_brain_report chooses them). " +
      "Change them with set_brain; load past calls with load_past_calls; read what each run did with brain_runs.",
    inputSchema: {
      type: "object",
      properties: { space: { type: "string", description: "A space's id or slug: say whether each part runs there." } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  handler: async (ctx, args) => {
    const db = getDb();
    const e = env();
    const viewer = viewerOf(ctx);
    const space = typeof args.space === "string" && args.space.trim() ? await findSpace(ctx, args.space.trim()) : null;
    if (typeof args.space === "string" && args.space.trim() && !space) return NOT_FOUND_SPACE();
    const switches = await orgSwitches(db, viewer.organisationId);
    const words = await brainWords(db, viewer.organisationId);
    const admin = ctx.user.role === "admin";
    const parts = [];
    for (const capability of BRAIN_CAPABILITIES) {
      const s = switches[capability];
      const off = await whyOff(db, viewer.organisationId, capability, space?.id ?? null, e);
      parts.push({
        capability,
        name: CAPABILITIES[capability].name,
        title: partTitle(capability, words),
        what: CAPABILITIES[capability].what(words),
        ai: CAPABILITIES[capability].ai,
        on: s.on,
        cap: s.cap,
        off_reason: off,
        off_words: off ? OFF_WORDS[off] : null,
        ...(admin ? { options: s.options } : {}),
      });
    }
    const named = await namedIdentity(db, viewer.organisationId);
    const identity = named && named.active ? { name: named.name, made_here: named.madeHere, ...(admin ? { user_id: named.userId, email: named.email } : {}) } : null;
    const why = !named ? (adminConnected(e) ? "none" : null) : !named.active ? "suspended" : null;
    const ai = aiStatus(e);
    let calls: Record<string, unknown> | undefined;
    if (admin) {
      const rows = await db.select({ waitingFor: brainCalls.waitingFor, n: count() }).from(brainCalls).where(and(eq(brainCalls.organisationId, viewer.organisationId), eq(brainCalls.status, "waiting"))).groupBy(brainCalls.waitingFor);
      const listen = listenOptions(switches.listen.options);
      const [heard] = await db.select({ calls: brainOrgSettings.arcticCalls, at: brainOrgSettings.arcticCallsAt }).from(brainOrgSettings).where(eq(brainOrgSettings.organisationId, viewer.organisationId));
      const unmatched = listen.unmatchedSpaceId ? await getSpace(db, viewer, { id: listen.unmatchedSpaceId }) : null;
      const load = await latestLoad(db, viewer.organisationId);
      calls = {
        waiting: rows.reduce((t, r) => t + Number(r.n), 0),
        waiting_for: Object.fromEntries(rows.map((r) => [r.waitingFor ?? "filing", Number(r.n)])),
        arctic_paired: !!arcticSecret(e),
        fennec_paired: !!fennecPeer(e),
        // H3: which calls arrive, where those with no company go, and why each waiting call waits.
        which: listen.calls,
        which_words: CALL_CHOICE_WORDS[listen.calls](words),
        arctic_holds: heard?.calls ?? null,
        arctic_heard_at: heard?.at ? iso(heard.at) : null,
        arctic_reachable: !!arcticPeer(e),
        unmatched_space: listen.unmatchedSpaceId ? (unmatched ? { id: unmatched.id, slug: unmatched.slug, name: unmatched.name } : { id: listen.unmatchedSpaceId, slug: null, name: null }) : null,
        unmatched_words: UNMATCHED_WORDS,
        // H3b: a space for a company with none, and what that does, in words.
        make_spaces: listen.makeSpaces,
        make_spaces_words: await makeSpacesWords(db, viewer.organisationId, words),
        waiting_reasons: (await waitingReasons(db, viewer, words)).map((r) => ({
          reason: r.reason,
          count: r.count,
          waits_for: r.waitsFor,
          would_place: r.wouldPlace,
          fix: r.fix,
          forget_from: r.forgetFrom ? iso(r.forgetFrom) : null,
          forget_until: r.forgetUntil ? iso(r.forgetUntil) : null,
        })),
        load: load ? loadAnswer(load) : null,
        load_offered: !load && !!arcticPeer(e),
      };
    }
    const moments = (await momentViews(db, viewer.organisationId, words, e)).map((m) => ({
      moment: m.id,
      name: m.name,
      what: m.what,
      reads: m.reads,
      event: m.event,
      on: m.on,
      ...(admin ? { waiting_for: m.waitingFor, waiting_words: m.waitingWords, last: m.last ? { at: iso(m.last.at), status: m.last.status, result: m.last.result, words: m.last.words } : null, withdrawals_waiting: m.withdrawals } : {}),
    }));
    return json({
      ...(space ? { space: { id: space.id, slug: space.slug, name: space.name } } : {}),
      parts,
      moments,
      identity,
      identity_words: why ? IDENTITY_WORDS[why] : named ? null : "Made the first time the brain needs it: a local agent a manager answers for.",
      ai: { mode: ai.mode, off_words: ai.offWords },
      ...(calls ? { calls } : {}),
      // 0102: the agents a manager chose to read the daily report (brain_report), for a manager.
      ...(admin ? { report_readers: (await reportReaders(db, viewer.organisationId)).map((r) => ({ user_id: r.userId, name: r.name, active: r.active, granted_at: iso(r.grantedAt) })) } : {}),
    });
  },
};

export const setBrainTool: Tool = {
  def: {
    name: "set_brain",
    title: "Switch a part of the brain on or off",
    description:
      `Change the brain, as Settings, Brain does. capability is one of ${CAPS}. ` +
      "Without space, a manager's change for the organisation: on, run_cap (the most steps one run takes; null for the default), options (call notes: folder, waitingDays, calls (\"shared\": calls shared with the whole organisation in Arctic; \"matched\": also every call not shared that has someone Fennec files under a company, whose notes then become a page every reader of that company's space can read; a manager's choice, here or on Settings, Brain), unmatchedSpaceId (a space's id for calls shared with the organisation that match no company, or null), makeSpaces (true: a company Fennec names on a call that has no space here is given one, of the type linked to Fennec companies with its defaults, and the call filed there; a manager's choice, here or on Settings, Brain; false always applies); follow-ups: onQuestion, onFinished, quietHours; briefings: folder, leadMinutes; gardener: cadence (daily or weekly), weekday 1 to 7, hour 0 to 23, aiFixes, openMax, suggest; overview pages: onCall, onSent, daily, each true or false, and showStage (writes each deal's stage on every reader's overview page; including people Fennec would not show the deal to; a manager's choice, here or on Settings, Brain); moments: each moment's id with true or false, \"corsac-signed\", \"fennec-stage\" and \"cape-calls\" (a phone call's notes filed in its client's space); what each files is read by every reader of the space it is filed in (describe_brain's moments say who), so switching one on is a manager's choice, here or on Settings, Brain) and identity_id (the agent it acts as, an active agent of the organisation). " +
      "With space, a change its managers make there: on only. An agent may switch a part off, never on. Answers the part as it is now and, where the change lets more people read, who now reads what (reads). Audited.",
    inputSchema: {
      type: "object",
      properties: {
        capability: { type: "string", enum: [...BRAIN_CAPABILITIES], description: "The part of the brain." },
        on: { type: "boolean", description: "true switches it on, false off." },
        space: { type: "string", description: "A space's id or slug: change it there only." },
        run_cap: { type: ["integer", "null"], minimum: 1, maximum: MAX_RUN_CAP, description: "The most steps one run takes (organisation only); null for the default." },
        options: { type: "object", description: "The part's own options (organisation only); call notes take folder, waitingDays, calls, unmatchedSpaceId and makeSpaces, follow-ups onQuestion, onFinished and quietHours, briefings folder and leadMinutes, the gardener cadence, weekday, hour, aiFixes, openMax and suggest, overview pages onCall, onSent, daily and showStage." },
        identity_id: { type: "string", description: "The user id of the agent the brain acts as (organisation only, a manager's)." },
        idempotency_key: { type: "string", description: keyDescription },
      },
      required: ["idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    if (args.capability !== undefined && !isCapability(args.capability)) return refuse("invalid-argument", `capability is one of ${CAPS}.`);
    if (args.on !== undefined && typeof args.on !== "boolean") return refuse("invalid-argument", "on is true or false.");
    if (args.options !== undefined && (typeof args.options !== "object" || args.options === null || Array.isArray(args.options))) return refuse("invalid-argument", "options is an object of the part's own keys.");
    if (args.identity_id !== undefined && typeof args.identity_id !== "string") return refuse("invalid-argument", "identity_id is a user id.");
    const cap = args.run_cap === undefined || args.run_cap === null ? args.run_cap : int(args.run_cap, "run_cap", { min: 1, max: MAX_RUN_CAP });
    if (typeof cap === "string") return refuse("invalid-argument", cap);
    const capability = args.capability as BrainCapability | undefined;
    const viewer = viewerOf(ctx);
    const db = getDb();
    const changing = args.on !== undefined || args.run_cap !== undefined || args.options !== undefined;
    if (changing && !capability) return refuse("invalid-argument", "Name the capability to change.");
    if (!changing && args.identity_id === undefined) return refuse("invalid-argument", "Send on, run_cap, options or identity_id: what to change.");

    try {
      if (typeof args.space === "string" && args.space.trim()) {
        if (!capability || typeof args.on !== "boolean" || args.run_cap !== undefined || args.options !== undefined || args.identity_id !== undefined) {
          return refuse("invalid-argument", "In a space, send capability and on only: the cap, options and identity are the organisation's.");
        }
        const space = await findSpace(ctx, args.space.trim());
        if (!space) return NOT_FOUND_SPACE();
        const on = args.on;
        const done = await oncePerKey(viewer, key, space.id, ["set_brain", space.id, capability, on], (tx) => setSpaceBrain(tx, viewer, space.id, capability, on));
        if (!done.ok) return KEY_REUSED();
        const off = await whyOff(db, viewer.organisationId, capability, space.id);
        return json({ capability, space: { id: space.id, slug: space.slug }, runs_here: off === null, off_reason: off, replayed: done.replayed });
      }
      if (ctx.user.role !== "admin") return ADMIN_ONLY("Only a manager changes the brain for the organisation. A space's managers switch a part off in their space (send space).");
      // What lets more people read (every matched call, H3; a space for a company with none, H3b; a deal's stage, H6;
      // a moment that files where more people read, H11) is a person's choice: a manager's, here as on screen (product
      // owner), answered with who now reads what (`reads`). An agent identity is a member, stopped above,
      // and `setOrgBrain` refuses anyone but a person.
      const before = await orgSwitches(db, viewer.organisationId);
      const words = await brainWords(db, viewer.organisationId);
      const sent = (args.options ?? {}) as Record<string, unknown>;
      const reads: string[] = [];
      if (capability === "page" && sent.showStage === true && !pageOptions(before.page.options).showStage) reads.push(STAGE_WORDS(words));
      if (capability === "listen" && sent.calls === "matched" && listenOptions(before.listen.options).calls !== "matched") reads.push(CALL_CHOICE_WORDS.matched(words));
      if (capability === "listen" && sent.makeSpaces === true && !listenOptions(before.listen.options).makeSpaces) reads.push(await makeSpacesWords(db, viewer.organisationId, words));
      if (capability === "moments") {
        const now = momentOptions(before.moments.options);
        for (const m of MOMENT_IDS) {
          const said = sent[m] === true && !now[m] && MOMENT_WIDENS[m] ? MOMENTS[m].reads(words) : null;
          if (said) reads.push(said);
        }
      }
      const [me] = await db.select({ email: users.email }).from(users).where(eq(users.id, viewer.id));
      // An organisation's change is in no space: its receipt is kept against the admin's personal space (set_suite_links').
      const personal = await ensurePersonalSpace(db, { id: viewer.id, organisationId: viewer.organisationId, email: me!.email });
      const request = ["set_brain", capability ?? null, args.on ?? null, args.run_cap === undefined ? "kept" : args.run_cap, args.options ?? null, args.identity_id ?? null];
      const done = await oncePerKey(viewer, key, personal, request, async (tx) => {
        if (capability && changing) await setOrgBrain(tx, viewer, capability, { on: args.on as boolean | undefined, cap: cap as number | null | undefined, options: args.options as Record<string, unknown> | undefined });
        if (typeof args.identity_id === "string") await setBrainIdentity(tx, viewer, args.identity_id);
      });
      if (!done.ok) return KEY_REUSED();
      const now = capability ? (await orgSwitches(db, viewer.organisationId))[capability] : null;
      const named = await namedIdentity(db, viewer.organisationId);
      return json({
        ...(now ? { capability, on: now.on, cap: now.cap, options: now.options } : {}),
        ...(reads.length && !done.replayed ? { reads } : {}),
        identity: named ? { user_id: named.userId, name: named.name, made_here: named.madeHere, active: named.active } : null,
        replayed: done.replayed,
      });
    } catch (e) {
      if (e instanceof NotFoundError) return NOT_FOUND_SPACE();
      if (e instanceof BrainSettingRefused && e.who) return refuse("refused", e.message, {}, { fix: e.fix, who: e.who, ...(e.spaceId ? { at: { spaceId: e.spaceId } } : {}) });
      if (e instanceof BrainSettingRefused || e instanceof IdentityRefused) return refuse("refused", e.message, {}, { fix: null, who: /admin/i.test(e.message) ? "admins" : /person who manages|managers/i.test(e.message) ? "space-managers" : "you" });
      if (e instanceof Error && /managing (this|the) space/i.test(e.message)) return refuse("forbidden", "Only the people managing this space switch the brain there.", {}, { fix: null, who: "space-managers" });
      throw e;
    }
  },
};

export const brainRunsTool: Tool = {
  def: {
    name: "brain_runs",
    title: "Read the brain's run log",
    description:
      "For a manager: the brain's recent runs, newest first. Each says its part, the space it worked in, how it ended (done, stopped with its reason, failed), " +
      "why its latest model call failed (ai_failure: cut-off, the answer hit its length limit; empty, the model answered with nothing; wrong-shape, not the shape asked for; refused; limited, Foxden Admin's limit; unreachable; null when it answered or none was made), " +
      "what it read (pages by title, and how many you may not open), what it made (versions, proposals, proposed pages, comments, purges), " +
      "what each of its questions to the model came to (questions: the page, outcome not-behind, written, proposed, partial (some edits fit and were suggested for review, the rest did not), unfit (edits whose text was not in the page word for word), wrong-shape, refused (refusal held: the space's most suggestions wait) or no-answer, how many edits fit and how many did not, and the model's one-line reason; a page you may not open has no title and no reason) " +
      "and what it spent (model calls and tokens; Vulpes keeps no budget). " +
      "A run's id is the session its writes carry: revert_ai_session with it undoes the run.",
    inputSchema: {
      type: "object",
      properties: {
        capability: { type: "string", enum: [...BRAIN_CAPABILITIES], description: "Only this part's runs." },
        space: { type: "string", description: "Only runs in this space (id or slug)." },
        run_id: { type: "string", description: "One run, by its brn_ id." },
        limit: { type: "integer", minimum: 1, maximum: RUNS_MAX, description: `At most this many (default 20, up to ${RUNS_MAX}).` },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  handler: async (ctx, args) => {
    if (ctx.user.role !== "admin") return ADMIN_ONLY("Only a manager reads the brain's run log.");
    if (args.capability !== undefined && !isCapability(args.capability)) return refuse("invalid-argument", `capability is one of ${CAPS}.`);
    const limit = int(args.limit, "limit", { min: 1, max: RUNS_MAX, fallback: 20 });
    if (typeof limit === "string") return refuse("invalid-argument", limit);
    let spaceId: string | undefined;
    if (typeof args.space === "string" && args.space.trim()) {
      const space = await findSpace(ctx, args.space.trim());
      if (!space) return NOT_FOUND_SPACE();
      spaceId = space.id;
    }
    const runs = await listRuns(getDb(), viewerOf(ctx), { capability: args.capability as BrainCapability | undefined, spaceId, runId: typeof args.run_id === "string" ? args.run_id : undefined, limit });
    return json({
      runs: runs.map((r) => ({
        id: r.id,
        capability: r.capability,
        space: r.space,
        status: r.status,
        reason: r.reason,
        ai_failure: r.aiFailure,
        started_at: iso(r.startedAt),
        finished_at: r.finishedAt ? iso(r.finishedAt) : null,
        read: r.read.map((p) => ({ page_id: p.pageId, title: p.title, version: p.version })),
        read_hidden: r.readHidden,
        made: r.made.map((m) => ({ kind: m.kind, page_id: m.pageId, title: m.title, proposal_id: m.proposalId })),
        questions: r.questions.map((q) => ({ page_id: q.pageId, title: q.title, outcome: q.outcome, edits: q.edits, unfit: q.unfit, reason: q.reason, refusal: q.refusal })),
        spent: { ai_calls: r.spent.aiCalls, input_tokens: r.spent.inputTokens, output_tokens: r.spent.outputTokens },
      })),
    });
  },
};

function loadAnswer(l: LoadView) {
  return {
    id: l.id,
    status: l.status,
    since: l.since,
    calls: l.calls,
    total: l.total,
    sent: l.sent,
    runs: l.pages,
    reason: l.reason,
    reason_words: l.reason ? (LOAD_REASON_WORDS[l.reason] ?? l.reason) : null,
    counted_at: iso(l.createdAt),
    finished_at: l.finishedAt ? iso(l.finishedAt) : null,
  };
}

export const loadPastCallsTool: Tool = {
  def: {
    name: "load_past_calls",
    title: "Load past calls from Arctic",
    description:
      "For a manager: load the calls Arctic holds from before the pairing, filed exactly as live calls are (a call already here is never filed twice). " +
      "Which calls is call notes' calls option as it is now (set_brain). Without start or stop it is a dry run: Arctic says how many it would send (count), nothing is sent, and the count is kept as a load to start (load.id). " +
      "The count also says, in without_space, how many of those calls have someone Fennec files under a company with no space here (calls; only: those with no company that has one; companies: how many such companies; checked: how many calls Fennec was asked about), and what that means with call notes' makeSpaces off (setting_off) and on (setting_on); unknown, with words, where it cannot say. " +
      "Then start: true with that load_id starts it, and the brain sends it on a page at a time (at most 25 calls a run, a run every two minutes) until it is done; stop: true stops it. " +
      "Never starts on its own. Answers the load: its status (counted, running, stopped, done, failed), total, sent and why it stopped. A start or a stop is kept once per idempotency key; a count may be repeated.",
    inputSchema: {
      type: "object",
      properties: {
        since: { type: "string", description: "Only calls that started on or after this day (YYYY-MM-DD); every call without it. For the count." },
        start: { type: "boolean", description: "true starts the counted load named by load_id." },
        load_id: { type: "string", description: "The load to start: the id a count answered." },
        stop: { type: "boolean", description: "true stops the load that is running, or drops a count nobody started." },
        idempotency_key: { type: "string", description: keyDescription },
      },
      required: ["idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    if (ctx.user.role !== "admin") return ADMIN_ONLY("Only a manager loads past calls.");
    if (args.since !== undefined && typeof args.since !== "string") return refuse("invalid-argument", "since is a day, YYYY-MM-DD.");
    if (args.start !== undefined && typeof args.start !== "boolean") return refuse("invalid-argument", "start is true or false.");
    if (args.stop !== undefined && typeof args.stop !== "boolean") return refuse("invalid-argument", "stop is true or false.");
    if (args.start && args.stop) return refuse("invalid-argument", "Send start or stop, not both.");
    if (args.start && typeof args.load_id !== "string") return refuse("invalid-argument", "Name the load to start (load_id): count first, without start.");
    const viewer = viewerOf(ctx);
    const db = getDb();
    try {
      if (args.stop || args.start) {
        // A start or a stop is kept once per key, against the admin's personal space (set_brain's); a count is a dry run.
        const [me] = await db.select({ email: users.email }).from(users).where(eq(users.id, viewer.id));
        const personal = await ensurePersonalSpace(db, { id: viewer.id, organisationId: viewer.organisationId, email: me!.email });
        const done = await oncePerKey(viewer, key, personal, ["load_past_calls", args.stop ? "stop" : "start", args.load_id ?? null], async (tx) => {
          if (args.stop) await stopLoad(tx, viewer);
          else await startLoad(tx, viewer, args.load_id as string);
        });
        if (!done.ok) return KEY_REUSED();
        const now = await latestLoad(db, viewer.organisationId);
        if (args.stop) return json({ load: now ? loadAnswer(now) : null, message: now?.status === "stopped" ? "Stopped. What Arctic already sent is filed as live calls are." : "No load was counted or running." });
        return json({ load: now ? loadAnswer(now) : null, message: now?.status === "done" ? "Nothing to send." : `Started: ${now?.total ?? 0} ${now?.total === 1 ? "call" : "calls"} to send, a page at a time.` });
      }
      const counted = await countPastCalls(db, viewer, typeof args.since === "string" && args.since.trim() ? args.since.trim() : null);
      const ws = counted.withoutSpace;
      const said = ws ? withoutSpaceWords(ws, counted.total, await brainWords(db, viewer.organisationId), listenOptions((await orgSwitches(db, viewer.organisationId)).listen.options)) : null;
      const without_space = !ws || !said ? null : "unknown" in ws || "unknown" in said ? { unknown: "unknown" in ws ? ws.unknown : null, words: "unknown" in said ? said.unknown : null } : { checked: ws.checked, of: counted.total, calls: ws.calls, only: ws.only, companies: ws.companies, now: said.now, words: said.head, setting_off: said.off, setting_on: said.on };
      return json({ count: counted.total, without_space, load: loadAnswer(counted), message: `Arctic would send ${counted.total} ${counted.total === 1 ? "call" : "calls"}. Nothing was sent: call again with start: true and load_id to send them.` });
    } catch (e) {
      if (e instanceof LoadRefused) return refuse("refused", e.message, {}, { fix: null, who: /admin/i.test(e.message) ? "admins" : "you" });
      throw e;
    }
  },
};

class TendRefused extends Error {}

export const tendSpaceTool: Tool = {
  def: {
    name: "tend_space",
    title: "Ask the gardener to tend a space now",
    description:
      "For a manager: the brain's gardener tends one space now, outside its schedule, as one run capped like any other (its fixes, suggestions and questions, then its note to the space's managers); the week's run still comes on schedule. " +
      `It runs in the background, shortly: read what it did with brain_runs (capability garden, space) or lint's gardener. One at a time per space, and at most one every ${TEND_NOW_FLOOR_MS / 60_000} minutes: asked again while one waits, it answers that one (already true); too soon, it is refused with retry_at. ` +
      "Refused with why when the gardener is off there, the brain's agent cannot act or open the space, or the space is mirrored. It never runs by itself.",
    inputSchema: {
      type: "object",
      properties: {
        space: { type: "string", description: "The space's id or slug (list_spaces)." },
        idempotency_key: { type: "string", description: keyDescription },
      },
      required: ["space", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    if (ctx.user.role !== "admin") return ADMIN_ONLY("Only a manager asks the gardener to tend a space now.");
    const space = typeof args.space === "string" && args.space.trim() ? await findSpace(ctx, args.space.trim()) : null;
    if (!space) return NOT_FOUND_SPACE();
    const viewer = viewerOf(ctx);
    // Once per key: a refusal keeps no receipt (it throws to roll it back), so the same key may ask again later.
    // A replay answers as the request did: asked, and waiting or done.
    let asked = { status: "queued", period: "", already: true } as TendNow;
    try {
      const done = await oncePerKey(viewer, key, space.id, ["tend_space", space.id], async (tx) => {
        asked = await tendNow(tx, viewer, space.id);
        if (asked.status === "refused") throw new TendRefused();
      });
      if (!done.ok) return KEY_REUSED();
    } catch (e) {
      if (!(e instanceof TendRefused)) throw e;
    }
    if (asked.status === "refused") {
      const who = asked.why === "space-off" || asked.why === "unreadable" ? "space-managers" : asked.why === "too-soon" || asked.why === "running" ? "you" : "admins";
      return refuse(asked.why === "not-found" ? "not-found" : "refused", asked.words, asked.retryAt ? { retry_at: iso(asked.retryAt) } : {}, { fix: null, who });
    }
    return json({
      space: { id: space.id, slug: space.slug, name: space.name },
      queued: true,
      already: asked.already,
      message: asked.already ? "The gardener is already asked to tend this space; it starts shortly." : "The gardener tends this space shortly, in the background. Read what it did with brain_runs.",
    });
  },
};

export const refreshOverviewTool: Tool = {
  def: {
    name: "refresh_overview",
    title: "Refresh a space's overview page",
    description:
      "Queues the brain to refresh the overview page of a space for one outside party (the page keyed overview: where things stand, the people, what they asked for, what was proposed, what is open and a dated timeline, each line citing its source and the day it was checked), and answers at once: the brain writes in the background, never while you wait. " +
      "For someone who may edit the space, where a manager switched overview pages on; refused busy with retry_at while the organisation is at its hourly limit of runs. Answers queued and run_at (at once, or the end of the floor after the space's last run: its runs are at least 15 minutes apart) and page (id, url) once there is one; read it with read_page. describe_library names each space's overview.",
    inputSchema: {
      type: "object",
      properties: {
        space: { type: "string", description: "The space's id or slug." },
        idempotency_key: { type: "string", description: keyDescription },
      },
      required: ["space", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  handler: async (ctx, args) => {
    if (!keyOf(args)) return KEY_REFUSED();
    const space = typeof args.space === "string" && args.space.trim() ? await findSpace(ctx, args.space.trim()) : null;
    if (!space) return NOT_FOUND_SPACE();
    // Asking twice in one window queues one run: the queue's own key is the space and the window.
    const asked = await askForPage(getDb(), viewerOf(ctx), space.id);
    if (!asked.queued) {
      if (asked.why === "forbidden") return refuse("forbidden", asked.words, {}, { fix: "Someone who may edit this space asks for it.", who: "space-managers" });
      if (asked.why === "switched-off" || asked.why === "space-off" || asked.why === "ai-off") return refuse("refused", asked.words, { off_reason: asked.why });
      // The organisation's hourly limit: retryable, with when there is room again.
      if (asked.why === "ceiling") return refuse("busy", asked.words, asked.retryAt ? { retry_at: iso(asked.retryAt) } : {}, { fix: `Ask again after ${asked.retryAt ? iso(asked.retryAt) : "the hour"}: the brain keeps so many overview pages an hour in an organisation.`, who: "you" });
      return refuse("invalid-argument", asked.words);
    }
    return json({
      space: { id: space.id, slug: space.slug, name: space.name },
      queued: true,
      run_at: iso(asked.runAt),
      page: asked.page ? { id: asked.page.id, title: asked.page.title, url: appUrl(`/p/${asked.page.id}`) } : null,
    });
  },
};
