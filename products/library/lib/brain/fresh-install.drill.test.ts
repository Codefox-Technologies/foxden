import { firstBootDoor, firstSignIn } from "@codefox/shared/auth/first-owner.ts";
import { signInMethods } from "@codefox/shared/auth/sign-in-methods.ts";
import { buildMeetingEnhanced } from "@codefox/shared/contracts/events.ts";
import { TIMESTAMP_HEADER } from "@codefox/shared/contracts/feed-client.ts";
import { SIGNATURE_HEADER, signBody } from "@codefox/shared/contracts/hmac.ts";
import { ARCTIC_LIBRARY_PATH, libraryArcticMessageSchema, verifyLibraryToArctic } from "@codefox/shared/contracts/library-arctic.ts";
import { SUITE_EVENTS_SUBSCRIPTION_PATH, suiteSubscriptionPayload, suiteSubscriptionRequestSchema } from "@codefox/shared/contracts/suite-event-subscribers.ts";
import { buildFennecCompanyEvent, FENNEC_LIBRARY_LOOKUP_PATH, LIBRARY_FENNEC_PATH, libraryLookupSchema, signFennecToLibrary, verifyLibraryToFennec } from "@codefox/shared/contracts/library-fennec.ts";
import { MEMBER_INVITATION_PATH, signMemberInvitation } from "@codefox/shared/contracts/provision.ts";
import { domainOf, orgIdForDomain } from "@codefox/shared/tenancy/domains.ts";
import { and, desc, eq, isNull, like, sql } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it, vi } from "vitest";
import { POST as adminMembers } from "@/app/api/admin/members/route";
import { POST as fromArctic } from "@/app/api/suite/arctic/route";
import { POST as fromFennec } from "@/app/api/suite/fennec/route";
import { fakeGateway, type GatewayCall, type GatewayReply } from "@/lib/ask/test-gateway";
import { findOrCreateSsoUser, needsSetup } from "@/lib/auth/provision";
import { adminConnected, arcticPeer, codefoxAuthConfig, ENV_KEYS, entraConfig, env, fennecPeer, googleOidcConfig, parseEnv } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { brainFollowups, brainRuns, jobOutbox, pages, spaces, spaceTypes, users, versions } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { call as mcp, ctxOf } from "@/lib/mcp/test-calls";
import { jobs } from "@/lib/outbox/handlers/brain";
import { invite } from "@/lib/rooms/invitees";
import { addItem } from "@/lib/rooms/items";
import { createRoom } from "@/lib/rooms/rooms";
import { asBefore0096 } from "@/lib/test/rooms";
import { listSpaceTypes } from "@/lib/spaces/types";
import { draftReply, endAll, readItem } from "@/lib/test/followups";
import type { Clock } from "@/lib/test/visits";
import { COMPANY_SPACE_NAME, FIRST_SPACE_NAME, STARTER_TEMPLATES, typesWithoutInstructions } from "@/lib/templates/starters";
import { writePage } from "@/lib/write/write";
import { brainIdentity, setBrainIdentity } from "./identity";
import { callKey } from "./listen/render";
import { OVERVIEW_KEY } from "./page/key";
import { listenOptions, orgSwitches } from "./settings";
import { suiteSwitches } from "@/lib/suite/settings";

/**
 * H15, the fresh-install drill's stack layer, on an empty database migrated by
 * the product's own one-shot and reached as its runtime login, with the environment `foxden init` gives Library's
 * container (`docker compose config` over the `.env` init wrote), with no key set by hand beside it:
 * scripts/fresh-install-drill.sh starts all of it. The whole loop, in the order a stranger's install lives it, through
 * Library's own routes and job handlers: the owner's first sign-in through Admin, what a fresh organisation starts
 * with, the brain's agent, Fennec's first client, a shared client call, its notes page and the client page, an internal
 * sync, and a room visit's follow-up draft. Arctic, Fennec and Admin are stand-ins answering their real contracts
 * (signed both ways); the model is a stand-in gateway. Fennec's stand-in holds Fennec's own end of the pair, as init
 * wrote it into Fennec's container (H15_FENNEC_ENV: its APP_ORIGIN, LIBRARY_ORIGIN and LIBRARY_FENNEC_SECRET), never
 * Library's. Nothing here is truncated: it needs the empty database.
 */

const { INIT_ENV_FILE, initEnv, fennecEnv } = vi.hoisted(() => {
  const fs = process.getBuiltinModule("node:fs");
  const file = process.env.H15_INIT_ENV;
  const read: Record<string, string> = file ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  const fennec: Record<string, string> = process.env.H15_FENNEC_ENV ? JSON.parse(fs.readFileSync(process.env.H15_FENNEC_ENV, "utf8")) : {};
  // The test harness puts two values of its own in first (Vitest's BASE_URL "/", then int-setup's defaults for it and
  // for ALLOWED_EMAIL_DOMAINS): Library is given back init's, before anything reads its environment.
  if (file) {
    process.env.BASE_URL = read.BASE_URL;
    if (!("ALLOWED_EMAIL_DOMAINS" in read)) delete process.env.ALLOWED_EMAIL_DOMAINS;
  }
  return { INIT_ENV_FILE: file, initEnv: read, fennecEnv: fennec };
});
const OWNER = "ops@example.com";
const ORG = orgIdForDomain(domainOf(OWNER));
/** What the drill sets beside init's environment for its own database and disk, never a finding. */
const DRILL_OWN = new Set(["DATABASE_URL", "LIBRARY_FILES_DIR", "NODE_ENV"]);

const db = () => getDb();
const NORTHWIND = { id: "cmp_h15northwind", name: "Northwind Trading" };
const DEAL = { id: "deal_h15renewal", title: "Northwind renewal", stage: "Proposal" };

/**
 * Fennec's rule for telling Library about a client (`announceIfClient`, products/crm/src/modules/library/events.ts):
 * only while `client_documents_in` is `library`, and only a company `client_spaces_for` makes a client (Northwind has a
 * deal, so anything but `none` counts it). Both start at Fennec's own defaults, read from its settings registry, so the
 * stand-in does what a fresh Fennec does (finding D4).
 */
const FENNEC_SETTINGS_SOURCE = readFileSync(new URL("../../../crm/src/modules/settings/registry.ts", import.meta.url), "utf8");
function fennecDefault(entry: string): string {
  const found = new RegExp(`const ${entry}: Entry<\\w+> = \\{[\\s\\S]*?\\n  fallback: "(\\w+)"`).exec(FENNEC_SETTINGS_SOURCE);
  if (!found) throw new Error(`the drill cannot read the default of Fennec's ${entry}`);
  return found[1]!;
}
const fennecSettings = { clientDocumentsIn: fennecDefault("CLIENT_DOCUMENTS_IN_ENTRY"), clientSpacesFor: fennecDefault("CLIENT_SPACES_FOR_ENTRY") };

/** Fennec adds Northwind with a deal (or turns its documents to Library, which announces the clients it has): the signed
 * `fennec.company.created` it sends, to the Library origin it was given with its own end of the pair, or null where its
 * rule sends nothing. */
async function fennecAnnouncesNorthwind(): Promise<Response | null> {
  if (fennecSettings.clientDocumentsIn !== "library" || fennecSettings.clientSpacesFor === "none") return null;
  const body = JSON.stringify(buildFennecCompanyEvent({ type: "fennec.company.created", orgId: ORG, id: "evt_h15company", company: NORTHWIND }));
  return fromFennec(new Request(`${fennecEnv.LIBRARY_ORIGIN}${LIBRARY_FENNEC_PATH}`, { method: "POST", body, headers: { "content-type": "application/json", ...signFennecToLibrary(body, fennecEnv.LIBRARY_FENNEC_SECRET!) } }));
}
const northwindSpace = async () => (await db().select().from(spaces).where(and(eq(spaces.organisationId, ORG), eq(spaces.linkedRecordId, NORTHWIND.id))))[0];

/** Everything Library asked of the other products, by host and path, in order. */
const asked: string[] = [];
let gatewayCalls = 0;

/** The model: an overview's sections citing every page it was sent, or a follow-up draft quoting its first page. */
function answer(call: GatewayCall): GatewayReply {
  gatewayCalls++;
  const ids = [...call.user.matchAll(/<page id="([^"]+)"/g)].map((m) => m[1]!);
  if (!ids.length) return draftReply(call);
  return {
    reply: {
      stands: [{ text: "Northwind starts in January, as agreed on the kick-off call.", pages: ids.slice(0, 1) }],
      people: [{ name: "Ana Lopez", role: "decides", text: "runs operations", pages: ids.slice(0, 1), replaces: "" }],
      asked: [{ text: "Can the plan be shared before Friday?", pages: ids.slice(0, 1), replaces: "" }],
      proposed: [],
      open: [],
    },
  };
}
const gateway = fakeGateway(answer);

/** What Library told the other products by itself, at first setup: which calls Arctic sends, which events Admin delivers. */
const told = { arcticCalls: null as string | null, adminTypes: null as string[] | null };

/** Fennec, Admin and Arctic as the box would have them: Fennec, at its own address, answers Library's questions signed
 * with the secret init gave Fennec; Arctic takes which calls Library asks for and Admin its subscription to the suite's
 * events, each signed with the secret init gave Library for it (a fresh install tells both by itself);
 * the rest is unreachable. */
async function others(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  asked.push(`${url.host}${url.pathname}`);
  if (fennecEnv.APP_ORIGIN && url.origin === new URL(fennecEnv.APP_ORIGIN).origin && url.pathname === FENNEC_LIBRARY_LOOKUP_PATH) {
    const raw = String(init?.body ?? "");
    if (!verifyLibraryToFennec({ rawBody: raw, headers: new Headers(init?.headers), secret: fennecEnv.LIBRARY_FENNEC_SECRET ?? "" }).ok) return Response.json({ error: "bad_signature" }, { status: 401 });
    const q = libraryLookupSchema.parse(JSON.parse(raw));
    if (q.type === "library.contacts.place") {
      const ours = q.emails.some((e) => e.endsWith("@northwind.example"));
      return Response.json({ companies: ours ? [{ id: NORTHWIND.id, name: NORTHWIND.name, deal: DEAL }] : [] });
    }
    if (q.type === "library.deal.read") {
      return Response.json({ found: true, deal: { ...DEAL, status: "open", url: `${url.origin}/deals/${DEAL.id}`, company: NORTHWIND, owner: null, contacts: [], documents: [] } });
    }
    if (q.type === "library.meetings.upcoming") return Response.json({ meetings: [] });
    return Response.json({ error: "unknown" }, { status: 404 });
  }
  const arctic = arcticPeer(env());
  if (arctic && url.origin === arctic.origin && url.pathname === ARCTIC_LIBRARY_PATH) {
    const raw = String(init?.body ?? "");
    if (!verifyLibraryToArctic({ rawBody: raw, headers: new Headers(init?.headers), secret: arctic.secret })) return Response.json({ error: "bad_signature" }, { status: 401 });
    const message = libraryArcticMessageSchema.parse(JSON.parse(raw));
    if (message.type !== "library.calls") return Response.json({ error: "not in this drill" }, { status: 503 });
    told.arcticCalls = message.calls;
    return Response.json({ calls: message.calls });
  }
  if (url.pathname === SUITE_EVENTS_SUBSCRIPTION_PATH) {
    const raw = String(init?.body ?? "");
    const headers = new Headers(init?.headers);
    const signed = signBody(suiteSubscriptionPayload(headers.get(TIMESTAMP_HEADER) ?? "", "library", raw), process.env.CODEFOX_AUTH_FEED_SECRET!);
    if (headers.get(SIGNATURE_HEADER) !== signed) return Response.json({ error: "bad_signature" }, { status: 401 });
    const asked = suiteSubscriptionRequestSchema.parse(JSON.parse(raw));
    told.adminTypes = [...asked.types].sort();
    return Response.json({ types: asked.types, enabled: true });
  }
  if (url.pathname.startsWith("/api/llm/")) return gateway.fetchImpl(String(input), init ?? {});
  return Response.json({ error: "not in this drill" }, { status: 503 });
}
vi.stubGlobal("fetch", others);
afterAll(() => vi.unstubAllGlobals());

/** Runs every queued brain job, as the delivery lane would, until none is left; answers the kinds run. */
async function runBrainJobs(): Promise<string[]> {
  const ran: string[] = [];
  for (let round = 0; round < 10; round++) {
    const queued = await db().select().from(jobOutbox).where(like(jobOutbox.kind, "library.deliver.brain.%"));
    if (!queued.length) break;
    for (const job of queued) {
      await db().delete(jobOutbox).where(eq(jobOutbox.id, job.id));
      const run = jobs[job.kind as keyof typeof jobs];
      if (!run) continue;
      await run(job.payload as Record<string, unknown>, { db: db(), job: job as never, lastAttempt: false });
      ran.push(job.kind);
    }
  }
  return ran;
}

function arcticSends(meetingId: string, title: string, attendees: Array<{ email: string; name: string; external: boolean }>) {
  const body = JSON.stringify(
    buildMeetingEnhanced({
      orgId: ORG,
      meetingId,
      title,
      sourceUrl: `https://meet.example.com/?meeting=${meetingId}`,
      startedAt: "2026-11-11T09:00:00.000Z",
      durationSec: 1800,
      attendees,
      summary: { tldr: "Northwind starts in January.", decisions: ["Weekly check-ins on Mondays."], actionItems: [{ text: "Share the plan by Friday.", owner: "Sam" }], topics: [] },
      transcript: "Every word said, which stays in Arctic.",
      visibility: "org",
      emittedAt: "2026-11-11T09:40:00.000Z",
    }),
  );
  const secret = process.env.LIBRARY_ARCTIC_SECRET!;
  return fromArctic(new Request("https://library.example.com/api/suite/arctic", { method: "POST", body, headers: { "content-type": "application/json", [SIGNATURE_HEADER]: signBody(body, secret) } }));
}

const pageIn = async (spaceId: string, key: string) =>
  (await db().select().from(pages).where(and(eq(pages.spaceId, spaceId), eq(pages.key, key), isNull(pages.trashedAt))))[0];
const latest = async (pageId: string) => (await db().select().from(versions).where(eq(versions.pageId, pageId)).orderBy(desc(versions.number)).limit(1))[0]!;
const spaceNamed = async (name: string) => (await db().select().from(spaces).where(and(eq(spaces.organisationId, ORG), eq(spaces.name, name))))[0];

/** What the steps leave for the ones after. */
const s = {} as { admin: { id: string; organisationId: string; role: "admin" }; agentId: string; northwind: string; callPage: string };

describe.skipIf(!INIT_ENV_FILE)("H15 stack layer: a fresh Library, as foxden init installs it, through the whole loop", () => {
  it("the environment init writes passes Library's own schema: Admin connected (AI, people), Arctic and Fennec paired (D1), the first owner named (D2)", () => {
    const e = parseEnv({ ...initEnv, DATABASE_URL: process.env.DATABASE_URL });
    expect(env().BASE_URL).toBe(initEnv.BASE_URL);
    expect(adminConnected(e)).toBe(true);
    expect(arcticPeer(e)).not.toBeNull();
    // D1: init pairs them. Library holds the secret Fennec's container holds, and each has the other's real address.
    expect(fennecPeer(e)).toEqual({ origin: new URL(fennecEnv.APP_ORIGIN!).origin, secret: fennecEnv.LIBRARY_FENNEC_SECRET });
    expect(new URL(fennecEnv.LIBRARY_ORIGIN!).origin).toBe(new URL(initEnv.BASE_URL!).origin);
    const door = firstBootDoor(signInMethods({ codefox: codefoxAuthConfig(e) !== null, google: googleOidcConfig(e) !== null, entra: entraConfig(e) !== null, password: true }), e.SEED_OWNER_EMAIL);
    expect(door).toEqual({ by: "sign_in", door: "codefox", owner: OWNER });
    // Nothing set by hand beside init's: the drill's own database and disk only.
    const handSet = ENV_KEYS.filter((k) => !DRILL_OWN.has(k) && (process.env[k] ?? "") !== (initEnv[k] ?? ""));
    expect(handSet).toEqual([]);
    console.log("[h15] init's env: Admin connected, Arctic and Fennec paired, the first owner named; no key set by hand");
  });

  it("the owner's first sign-in through Admin makes the first admin with init's env, and nobody else's ends first boot", async () => {
    expect(await needsSetup(db())).toBe(true);
    const refused = await firstSignIn(db(), { email: "sam@example.com", ownerEmail: env().SEED_OWNER_EMAIL, isSetUp: async (q) => !(await needsSetup(q as never)), claim: async () => null });
    expect(refused).toEqual({ kind: "not_owner" });
    const owner = await findOrCreateSsoUser(db(), { email: OWNER, name: "Olu Owner", orgId: ORG });
    expect(owner).toMatchObject({ email: OWNER, role: "admin", organisationId: ORG, kind: "person" });
    s.admin = { id: (owner as { id: string }).id, organisationId: ORG, role: "admin" };
  });

  it("a fresh organisation starts with the starter templates, a Wiki with instructions for agents, and a Company space agents write in, named for calls with no client (H5, H7)", async () => {
    const templates = await spaceNamed("Templates");
    const titles = (await db().select({ title: pages.title }).from(pages).where(eq(pages.spaceId, templates!.id))).map((p) => p.title).sort();
    expect(titles).toEqual(STARTER_TEMPLATES.map((t) => t.title).sort());
    const wiki = await spaceNamed(FIRST_SPACE_NAME);
    expect(await pageIn(wiki!.id, "instructions")).toBeDefined();
    const company = await spaceNamed(COMPANY_SPACE_NAME);
    const [type] = await db().select().from(spaceTypes).where(eq(spaceTypes.id, company!.typeId!));
    expect({ visibility: company!.visibility, agents: type!.agents }).toEqual({ visibility: "org", agents: "write" });
    expect(await typesWithoutInstructions(db(), ORG)).toEqual([]);
    // Linked from the organisation's first sign-in because init paired Fennec (D1); unpaired, it would wait for Fennec's first event.
    const clients = (await listSpaceTypes(db(), ORG)).find((t) => t.key === "clients")!;
    expect(clients.link).toEqual({ app: "fennec", recordType: "company" });
    const listen = (await orgSwitches(db(), ORG)).listen;
    expect(listenOptions(listen.options).unmatchedSpaceId).toBe(company!.id);
  });

  it("the brain's parts are on, and so is what connects it (17 Nov 2026): every matched call, a space for a company with none, the deal's stage, every moment, links in pages", async () => {
    const parts = await orgSwitches(db(), ORG);
    expect(Object.fromEntries(Object.values(parts).map((p) => [p.capability, p.on]))).toEqual({ listen: true, followup: true, brief: true, garden: true, page: true, moments: true });
    const listen = listenOptions(parts.listen.options);
    expect({ calls: listen.calls, makeSpaces: listen.makeSpaces }).toEqual({ calls: "matched", makeSpaces: true });
    expect(parts.page.options).toEqual({ showStage: true });
    expect(parts.moments.options).toEqual({ "corsac-signed": true, "fennec-stage": true, "cape-calls": true });
    expect(await suiteSwitches(db(), ORG)).toEqual({ fennec: true, recall: true, corsac: true });
    expect((await listSpaceTypes(db(), ORG)).map((t) => t.linkMentions)).toEqual(["on", "on"]);
  });

  it("with Admin connected the brain waits for an agent and says why (D3); Admin's invitation makes one, and an admin names it", async () => {
    const before = await brainIdentity(db(), ORG);
    expect(before).toMatchObject({ ok: false, why: "none" });
    console.log(`[h15] before an agent is named: ${(before as { words: string }).words}`);
    const signed = signMemberInvitation({ v: 1, app: "library", identityId: "idn_h15youragent", email: "your-agent@agents.example.com", name: "Your agent", role: "member", kind: "agent", ownerAppUserId: s.admin.id }, process.env.CODEFOX_AUTH_FEED_SECRET!, Date.now() / 1000);
    const made = await adminMembers(new Request(`https://library.example.com${MEMBER_INVITATION_PATH}`, { method: "POST", body: signed.body, headers: signed.headers }));
    const answer = (await made.json()) as { status: string; externalUserId: string };
    expect(answer.status).toBe("created");
    s.agentId = answer.externalUserId;
    expect(await brainIdentity(db(), ORG)).toMatchObject({ ok: false, why: "none" });
    expect(await setBrainIdentity(db(), s.admin, s.agentId)).toBe(true);
    expect(await brainIdentity(db(), ORG)).toMatchObject({ ok: true, userId: s.agentId });
  });

  it("describe_library tells the agent what to read first", async () => {
    const res = await mcp(ctxOf({ id: s.agentId, organisationId: ORG, kind: "agent", name: "Your agent" }), "describe_library");
    const first = res.data.read_first as Array<{ title: string; space?: { name: string } }>;
    expect(first.length).toBeGreaterThan(0);
    expect(first.every((r) => r.title === "Instructions for agents")).toBe(true);
    console.log(`[h15] describe_library read_first: ${first.map((r) => r.space?.name ?? "each space type").join("; ")}`);
  });

  // H15 finding D4: with its settings as shipped Fennec tells Library about no client. Library's own fallback
  // (makeSpaces) is on, so a client's first call makes its space, but nothing does before a call
  // (changing Fennec's default is the recommended fix). Fails while the finding stands; whoever closes it makes it
  // an ordinary test (and drops the setting below).
  it.fails("Fennec's first client gets its space with no setting touched (D4: it does not)", async () => {
    const sent = await fennecAnnouncesNorthwind();
    if (!sent) console.log(`[h15] D4: Fennec's first client, its settings as shipped (client_documents_in ${fennecSettings.clientDocumentsIn}): Library is not told, so there is no client space`);
    expect(await northwindSpace()).toBeDefined();
  });

  it("set by hand to go on (D4): Fennec's client documents in Library, which announces its clients; the first gets its space, linked to the company", async () => {
    fennecSettings.clientDocumentsIn = "library";
    console.log("[h15] set by hand to go on: Fennec's client_documents_in = library (Settings, Options, Client documents), finding D4");
    const res = await fennecAnnouncesNorthwind();
    expect(await res?.json()).toEqual({ outcome: "created" });
    const space = (await northwindSpace())!;
    expect(space.name).toBe(NORTHWIND.name);
    s.northwind = space.id;
  });

  it("a shared client call becomes a notes page in the client's space, linked to the company and the deal, without the transcript", async () => {
    const res = await arcticSends("m_h15kickoff", "Kick-off", [{ email: "ana@northwind.example", name: "Ana Lopez", external: true }, { email: OWNER, name: "Olu Owner", external: false }]);
    expect(await res.json()).toEqual({ outcome: "taken" });
    const ran = await runBrainJobs();
    console.log(`[h15] jobs after the call: ${ran.join(", ")}`);
    const page = await pageIn(s.northwind, callKey("m_h15kickoff"));
    expect(page?.title).toBe("Kick-off, 11 Nov 2026");
    const v = await latest(page!.id);
    expect(v.markdown).toContain(`company: "[[fennec:company/${NORTHWIND.id}|${NORTHWIND.name}]]"`);
    expect(v.markdown).toContain(`deal: "[[fennec:deal/${DEAL.id}|${DEAL.title}]]"`);
    expect(v.markdown).not.toContain("Every word said");
    const [author] = await db().select({ kind: users.kind }).from(users).where(eq(users.id, v.authorIds[0]!));
    expect(author?.kind).toBe("agent");
    s.callPage = page!.id;
  });

  it("Arctic was told to send every matched call and Admin asked for the moments' events, by first setup alone", () => {
    expect(told.arcticCalls).toBe("matched");
    expect(told.adminTypes).toEqual(["cape.call.deleted", "cape.call.ended", "corsac.document.completed", "fennec.deal.stage_changed"]);
    console.log(`[h15] told by first setup: Arctic sends ${told.arcticCalls} calls; Admin delivers ${told.adminTypes!.join(", ")}`);
  });

  it("the client page is kept from the call, and cites it", async () => {
    const overview = await pageIn(s.northwind, OVERVIEW_KEY);
    expect(overview, "an overview page in the client's space").toBeDefined();
    const v = await latest(overview!.id);
    expect(v.markdown).toContain(`/p/${s.callPage}`);
    expect(gatewayCalls).toBeGreaterThan(0);
    console.log(`[h15] client page "${overview!.title}", version ${v.number}, cites the call`);
  });

  it("an internal sync shared with the organisation is filed in Company", async () => {
    const res = await arcticSends("m_h15weekly", "Weekly sync", [{ email: OWNER, name: "Olu Owner", external: false }, { email: "sam@example.com", name: "Sam", external: false }]);
    expect(await res.json()).toEqual({ outcome: "taken" });
    await runBrainJobs();
    const company = await spaceNamed(COMPANY_SPACE_NAME);
    expect((await pageIn(company!.id, callKey("m_h15weekly")))?.title).toBe("Weekly sync, 11 Nov 2026");
  });

  it("a published room a client reads to the end produces a follow-up draft, as the brain's agent, sent by nobody", async () => {
    const pageId = newId("pge");
    await db().insert(pages).values({ id: pageId, organisationId: ORG, spaceId: s.northwind, sortKey: "a1", kind: "doc", title: "The plan" });
    const written = await writePage({ actor: { id: s.admin.id, kind: "person" }, organisationId: ORG, pageId, baseVersion: null, markdown: "# The plan\n\nTwelve weeks, starting in January, with a check-in every Monday.\n", channel: "import", idempotencyKey: newId("job") });
    expect(written.ok).toBe(true);
    const roomId = await asBefore0096(await createRoom(db(), s.admin, { spaceId: s.northwind, preset: "deal", name: "Northwind: the plan", preparedFor: NORTHWIND.name }));
    const item = await addItem(db(), s.admin, roomId, { pageId, version: "latest" });
    const r = await invite(db(), s.admin, roomId, { name: "Ana Lopez", email: "ana@northwind.example", send: false });
    const clock: Clock = { t: Date.now() };
    await readItem(clock, { id: r.inviteeId, token: new URL(r.link).pathname.split("/")[2]!, name: "Ana Lopez", email: "ana@northwind.example" }, item, 45);
    await endAll(clock);
    const ran = await runBrainJobs();
    expect(ran).toContain("library.deliver.brain.followup");
    const [draft] = await db().select().from(brainFollowups).where(eq(brainFollowups.roomId, roomId));
    expect(draft).toMatchObject({ trigger: "finished", state: "draft" });
    const [run] = await db().select().from(brainRuns).where(eq(brainRuns.id, draft!.runId));
    expect(run).toMatchObject({ capability: "followup", status: "done", actorId: s.agentId });
    console.log(`[h15] follow-up draft for the room, state ${draft!.state}; Library asked: ${[...new Set(asked)].join(", ")}`);
  });

  it("left nothing it could not run", async () => {
    const left = await db().select({ kind: jobOutbox.kind, n: sql<number>`count(*)::int` }).from(jobOutbox).groupBy(jobOutbox.kind);
    console.log(`[h15] other jobs queued (not run by the drill): ${left.map((l) => `${l.kind} ${l.n}`).join(", ") || "none"}`);
    expect(left.filter((l) => l.kind.startsWith("library.deliver.brain."))).toEqual([]);
  });
});
