import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { memberInvitationResultSchema, verifyMemberInvitation } from "@codefox/shared/contracts/provision.ts";
import { newId } from "@/common/ids";

/**
 * Agent identities against a real database (migration 0025): a non-human
 * principal the console creates, grants (member only), credentials with a
 * `cfs_` key and provisions into a product — and that no sign-in path, and no
 * provider link, can ever reach.
 *
 * Requires migrations already applied to TEST_DATABASE_URL:
 *   DATABASE_URL=$TEST_DATABASE_URL node scripts/db-migrate.mjs
 */

const tag = () => randomBytes(4).toString("hex");
const ALLOWED_DOMAIN = `allowed-${tag()}.test`;
const FENNEC_SECRET = "f".repeat(40);
const CORSAC_SECRET = "c".repeat(40);
const LIBRARY_SECRET = "l".repeat(40);
const PAMPAS_SECRET = "p".repeat(40);

describe("agent identities", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let orm: typeof import("drizzle-orm");
  let identitiesSvc: typeof import("@/modules/identities/service");
  let signin: typeof import("@/modules/signin/service");
  let email: typeof import("@/modules/signin/email");
  let grants: typeof import("@/modules/grants/service");
  let keys: typeof import("@/modules/mcp-keys/service");
  let provision: typeof import("@/modules/provision/service");
  let events: typeof import("@/modules/mcp-events/service");

  const createdOrgIds: string[] = [];
  const createdIdentityIds: string[] = [];
  let homeOrgId: string;
  let clientOrgId: string;
  let ownerId: string;
  let clientPersonId: string;
  let agentId: string;
  const agentEmail = `fox-${tag()}@agents.${ALLOWED_DOMAIN}`;
  let saved: Record<string, string | undefined> = {};

  async function person(address: string, orgId: string) {
    const id = newId("idn");
    createdIdentityIds.push(id);
    await db.insert(schema.identities).values({ id, email: address, name: "Owner Person", orgId });
    return id;
  }

  async function auditFor(entityId: string, action: string) {
    return db
      .select()
      .from(schema.auditLog)
      .where(orm.and(orm.eq(schema.auditLog.entityId, entityId), orm.eq(schema.auditLog.action, action)));
  }

  async function linksOf(identityId: string) {
    return db.select().from(schema.ssoLinks).where(orm.eq(schema.ssoLinks.identityId, identityId));
  }

  beforeAll(async () => {
    // Env parses once, on first use, so these are set before any import reaches it.
    saved = {
      SIGNIN_ALLOWED_DOMAINS: process.env.SIGNIN_ALLOWED_DOMAINS,
      FEED_SECRET_FENNEC: process.env.FEED_SECRET_FENNEC,
      FEED_SECRET_CORSAC: process.env.FEED_SECRET_CORSAC,
      FEED_SECRET_LIBRARY: process.env.FEED_SECRET_LIBRARY,
      FEED_SECRET_PAMPAS: process.env.FEED_SECRET_PAMPAS,
      LIBRARY_ORIGIN: process.env.LIBRARY_ORIGIN,
    };
    process.env.SIGNIN_ALLOWED_DOMAINS = ALLOWED_DOMAIN;
    process.env.FEED_SECRET_FENNEC = FENNEC_SECRET;
    process.env.FEED_SECRET_CORSAC = CORSAC_SECRET;
    process.env.FEED_SECRET_LIBRARY = LIBRARY_SECRET;
    process.env.FEED_SECRET_PAMPAS = PAMPAS_SECRET;
    process.env.LIBRARY_ORIGIN = "https://docs.example.test";

    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    orm = await import("drizzle-orm");
    identitiesSvc = await import("@/modules/identities/service");
    signin = await import("@/modules/signin/service");
    email = await import("@/modules/signin/email");
    grants = await import("@/modules/grants/service");
    keys = await import("@/modules/mcp-keys/service");
    provision = await import("@/modules/provision/service");
    events = await import("@/modules/mcp-events/service");

    const existingHome = await db
      .select({ id: schema.orgs.id })
      .from(schema.orgs)
      .where(orm.eq(schema.orgs.kind, "home"));
    if (existingHome[0]) {
      homeOrgId = existingHome[0].id;
    } else {
      homeOrgId = newId("org");
      createdOrgIds.push(homeOrgId);
      await db.insert(schema.orgs).values({ id: homeOrgId, name: "Codefox", kind: "home" });
    }
    clientOrgId = newId("org");
    createdOrgIds.push(clientOrgId);
    await db.insert(schema.orgs).values({ id: clientOrgId, name: "Client", kind: "client" });

    ownerId = await person(`owner-${tag()}@${ALLOWED_DOMAIN}`, homeOrgId);
    clientPersonId = await person(`client-${tag()}@client.test`, clientOrgId);
  });

  afterAll(async () => {
    for (const id of createdIdentityIds) {
      await db.delete(schema.mcpApiKeys).where(orm.eq(schema.mcpApiKeys.identityId, id));
    }
    for (const id of [...createdIdentityIds].reverse()) {
      await db.delete(schema.identities).where(orm.eq(schema.identities.id, id));
    }
    for (const id of createdOrgIds) {
      await db.delete(schema.orgs).where(orm.eq(schema.orgs.id, id));
    }
    await sql.end();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  describe("createAgentIdentity", () => {
    it("creates an active agent in the home org, owned, with no sso_links row, and audits it", async () => {
      const agent = await identitiesSvc.createAgentIdentity(db, {
        name: "Fox",
        email: agentEmail.toUpperCase(),
        ownerIdentityId: ownerId,
        actorIdentityId: ownerId,
      });
      agentId = agent.id;
      createdIdentityIds.push(agentId);

      expect(agent).toMatchObject({
        email: agentEmail,
        name: "Fox",
        kind: "agent",
        status: "active",
        orgId: homeOrgId,
        ownerIdentityId: ownerId,
        lastLoginAt: null,
      });
      expect(await linksOf(agentId)).toHaveLength(0);
      const [audit] = await auditFor(agentId, "identity.agent_created");
      expect(audit).toMatchObject({ actorIdentityId: ownerId, after: { ownerIdentityId: ownerId } });

      const [listed] = await identitiesSvc.listIdentities(db, { email: agentEmail });
      expect(listed).toMatchObject({ kind: "agent", ownerName: "Owner Person" });
    });

    it("attack: an address on a sign-in domain — a Google account there could arrive with it", async () => {
      await expect(
        identitiesSvc.createAgentIdentity(db, {
          name: "Fox",
          email: `fox-${tag()}@${ALLOWED_DOMAIN}`,
          ownerIdentityId: ownerId,
          actorIdentityId: ownerId,
        }),
      ).rejects.toMatchObject({ code: "agent_email_on_signin_domain" });
    });

    it("refuses an owner who is not an active person in the home org", async () => {
      for (const ownerIdentityId of [clientPersonId, agentId, "idn_nobody"]) {
        await expect(
          identitiesSvc.createAgentIdentity(db, {
            name: "Fox",
            email: `other-${tag()}@agents.${ALLOWED_DOMAIN}`,
            ownerIdentityId,
            actorIdentityId: ownerId,
          }),
        ).rejects.toMatchObject({ code: "agent_owner_invalid" });
      }
    });

    it("refuses an address that already belongs to somebody — one identity per email", async () => {
      await expect(
        identitiesSvc.createAgentIdentity(db, {
          name: "Fox two",
          email: agentEmail,
          ownerIdentityId: ownerId,
          actorIdentityId: ownerId,
        }),
      ).rejects.toMatchObject({ code: "email_taken" });
    });
  });

  describe("an agent never signs in", () => {
    it("attack: SSO claim — a verified Google account at the agent's address cannot claim it", async () => {
      const subject = `g-${tag()}`;
      const result = await signin.resolveSsoIdentity(db, {
        provider: "google",
        subject,
        email: agentEmail,
        name: "Mallory",
        picture: null,
      });
      expect(result).toMatchObject({ ok: false, refusal: "agent_cannot_sign_in" });
      expect(await linksOf(agentId)).toHaveLength(0);
      const bound = await db.select().from(schema.ssoLinks).where(orm.eq(schema.ssoLinks.subject, subject));
      expect(bound).toHaveLength(0);
    });

    it("attack: a deliberate link — linkSsoSubject refuses to bind any provider to an agent", async () => {
      await expect(
        identitiesSvc.linkSsoSubject(db, agentId, "entra", `oid-${tag()}`, ownerId),
      ).rejects.toMatchObject({ code: "identity_is_agent" });
      expect(await linksOf(agentId)).toHaveLength(0);
    });

    it("attack: the email path — a redeemed link at the agent's address is refused, and none is ever mailed", async () => {
      expect(await email.signInWithEmail(db, agentEmail)).toMatchObject({
        ok: false,
        refusal: "agent_cannot_sign_in",
      });

      let delivered = false;
      const outcome = await email.issueSignInLink(
        db,
        agentEmail,
        {},
        async () => {
          delivered = true;
          return { ok: true };
        },
        "https://admin.test",
      );
      expect(outcome.status).toBe("suppressed");
      expect(delivered).toBe(false);
    });
  });

  describe("grants and keys", () => {
    it("clamps an agent to member: admin is refused by both grant paths, member is granted", async () => {
      await expect(
        grants.grantApp(db, { identityId: agentId, app: "fennec", role: "admin", actorIdentityId: ownerId }),
      ).rejects.toMatchObject({ code: "agent_member_only" });
      await expect(
        grants.setAppRole(db, { identityId: agentId, app: "recall", role: "admin", actorIdentityId: ownerId }),
      ).rejects.toMatchObject({ code: "agent_member_only" });

      const result = await grants.setAppRole(db, {
        identityId: agentId,
        app: "fennec",
        role: "member",
        actorIdentityId: ownerId,
      });
      expect(result.outcome).toBe("granted");
      await expect(
        grants.setAppRole(db, { identityId: agentId, app: "fennec", role: "admin", actorIdentityId: ownerId }),
      ).rejects.toMatchObject({ code: "agent_member_only" });
    });

    it("mints a cfs_ key for an agent, audited with the owner who minted it, and it authenticates", async () => {
      const { token, row } = await keys.createAgentSuiteKey(db, {
        identityId: agentId,
        label: "agent box",
        actorIdentityId: ownerId,
      });
      expect(token.startsWith("cfs_")).toBe(true);
      expect(row.resource).toBe("suite");
      expect(await keys.authenticateSuiteKey(db, token)).toMatchObject({ identityId: agentId, name: "Fox" });
      const [audit] = await auditFor(row.id, "mcp_key.created");
      expect(audit).toMatchObject({ actorIdentityId: ownerId, after: { identityId: agentId, resource: "suite" } });

      const [listed] = (await keys.listAllMcpKeys(db)).filter((k) => k.id === row.id);
      expect(listed?.kind).toBe("agent");
    });

    it("attack: minting for a person — the rule that nobody mints another person's key stands", async () => {
      await grants.grantApp(db, { identityId: clientPersonId, app: "recall", role: "member", actorIdentityId: ownerId });
      await expect(
        keys.createAgentSuiteKey(db, { identityId: clientPersonId, label: "theirs", actorIdentityId: ownerId }),
      ).rejects.toMatchObject({ reason: "not_an_agent" });
      const theirs = await keys.listMcpKeys(db, clientPersonId);
      expect(theirs).toHaveLength(0);
    });
  });

  describe("provisioning into a product", () => {
    it("sends kind: agent, links the user the product created, and re-emits the grant with its id", async () => {
      let sent: { raw: string; headers: Headers } | null = null;
      const fetchImpl = (async (_url: string, init: RequestInit) => {
        sent = { raw: init.body as string, headers: new Headers(init.headers as Record<string, string>) };
        return new Response(JSON.stringify({ status: "created", externalUserId: "usr_fox_agent" }), { status: 200 });
      }) as unknown as typeof fetch;

      const outcome = await provision.inviteIntoProduct(db, agentId, "fennec", { fetchImpl });
      expect(outcome).toEqual({ app: "fennec", status: "linked", detail: "created by the product" });

      const verified = verifyMemberInvitation({
        raw: sent!.raw,
        headers: sent!.headers,
        secret: FENNEC_SECRET,
        app: "fennec",
        nowSec: Date.now() / 1000,
      });
      expect(verified).toMatchObject({ ok: true, invitation: { kind: "agent", name: "Fox", role: "member" } });

      const [link] = await db
        .select()
        .from(schema.appIdentities)
        .where(orm.eq(schema.appIdentities.identityId, agentId));
      expect(link).toMatchObject({ app: "fennec", externalUserId: "usr_fox_agent" });
      const granted = await db
        .select()
        .from(schema.accessEvents)
        .where(
          orm.and(
            orm.eq(schema.accessEvents.identityId, agentId),
            orm.eq(schema.accessEvents.externalUserId, "usr_fox_agent"),
            orm.eq(schema.accessEvents.kind, "granted"),
          ),
        );
      expect(granted).toHaveLength(1);
    });

    // Library files an agent beside its owner, so the invitation names
    // the owner as Library knows them: the owner's own linked account there, never an address.
    it("names the agent's owner by their account in the product, once the owner has one there", async () => {
      const agent = await identitiesSvc.createAgentIdentity(db, {
        name: "Decks",
        email: `decks-${tag()}@agents.${ALLOWED_DOMAIN}`,
        ownerIdentityId: ownerId,
        actorIdentityId: ownerId,
      });
      createdIdentityIds.push(agent.id);
      await grants.grantApp(db, { identityId: agent.id, app: "library", role: "member", actorIdentityId: ownerId });

      const sent: Array<Record<string, unknown>> = [];
      const library = (answer: unknown, status = 200) =>
        (async (url: string, init: RequestInit) => {
          expect(url).toBe("https://docs.example.test/api/admin/members");
          const verified = verifyMemberInvitation({
            raw: init.body as string,
            headers: new Headers(init.headers as Record<string, string>),
            secret: LIBRARY_SECRET,
            app: "library",
            nowSec: Date.now() / 1000,
          });
          if (!verified.ok) throw new Error(verified.error);
          sent.push(verified.invitation);
          return new Response(JSON.stringify(answer), { status });
        }) as unknown as typeof fetch;

      // The owner has no Library account yet: nothing names them, and Library refuses to place the agent.
      const refused = await provision.inviteIntoProduct(db, agent.id, "library", {
        fetchImpl: library({ error: "owner_unknown" }, 409),
      });
      expect(refused).toEqual({ app: "library", status: "failed", detail: provision.AGENT_OWNER_UNKNOWN });
      expect(sent[0]).toMatchObject({ kind: "agent" });
      expect(sent[0]).not.toHaveProperty("ownerAppUserId");

      // Linked by their first sign-in there, the owner travels as their Library user id.
      await grants.grantApp(db, { identityId: ownerId, app: "library", role: "member", actorIdentityId: ownerId });
      await grants.linkAppIdentity(db, { identityId: ownerId, app: "library", externalUserId: "usr_owner_in_library" });
      const created = await provision.inviteIntoProduct(db, agent.id, "library", {
        fetchImpl: library({ status: "created", externalUserId: "usr_decks_in_library" }),
      });
      expect(created).toEqual({ app: "library", status: "linked", detail: "created by the product" });
      expect(sent[1]).toMatchObject({ kind: "agent", ownerAppUserId: "usr_owner_in_library" });
    });
  });

  describe("an agent is never linked to somebody else's account (review B1, S1, S3, S4)", () => {
    let foxTwo: string;
    const answering = (body: unknown) =>
      (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch;
    const linksIn = async (identityId: string) =>
      db.select().from(schema.appIdentities).where(orm.eq(schema.appIdentities.identityId, identityId));

    beforeAll(async () => {
      const agent = await identitiesSvc.createAgentIdentity(db, {
        name: "Fox Two",
        email: `fox-two-${tag()}@agents.${ALLOWED_DOMAIN}`,
        ownerIdentityId: ownerId,
        actorIdentityId: ownerId,
      });
      foxTwo = agent.id;
      createdIdentityIds.push(foxTwo);
      await grants.grantApp(db, { identityId: foxTwo, app: "fennec", role: "member", actorIdentityId: ownerId });
      await grants.grantApp(db, { identityId: foxTwo, app: "recall", role: "member", actorIdentityId: ownerId });
      await grants.grantApp(db, { identityId: foxTwo, app: "corsac", role: "member", actorIdentityId: ownerId });
    });

    it("S1: Corsac provisions agents now: it is sent kind agent, and a conflict there links nothing", async () => {
      let sent: { raw: string; headers: Headers } | null = null;
      const outcome = await provision.inviteIntoProduct(db, foxTwo, "corsac", {
        fetchImpl: (async (_url: string, init: RequestInit) => {
          sent = { raw: init.body as string, headers: new Headers(init.headers as Record<string, string>) };
          return new Response(JSON.stringify({ status: "conflict", externalUserId: null }), { status: 200 });
        }) as unknown as typeof fetch,
      });
      const verified = verifyMemberInvitation({
        raw: sent!.raw,
        headers: sent!.headers,
        secret: CORSAC_SECRET,
        app: "corsac",
        nowSec: Date.now() / 1000,
      });
      expect(verified).toMatchObject({ ok: true, invitation: { kind: "agent", role: "member" } });
      expect(outcome).toEqual({ app: "corsac", status: "failed", detail: provision.AGENT_ADDRESS_HELD });
      expect(await linksIn(foxTwo)).toEqual([]);
    });

    it("sends an agent to a product that takes only agents (Pampas), and a person there nothing", async () => {
      const agent = await identitiesSvc.createAgentIdentity(db, {
        name: "Forms",
        email: `forms-${tag()}@agents.${ALLOWED_DOMAIN}`,
        ownerIdentityId: ownerId,
        actorIdentityId: ownerId,
      });
      createdIdentityIds.push(agent.id);
      await grants.grantApp(db, { identityId: agent.id, app: "pampas", role: "member", actorIdentityId: ownerId });
      let sent: { raw: string; headers: Headers } | null = null;
      const fetchImpl = (async (_url: string, init: RequestInit) => {
        sent = { raw: init.body as string, headers: new Headers(init.headers as Record<string, string>) };
        return new Response(JSON.stringify({ status: "created", externalUserId: "usr_forms_agent" }), { status: 200 });
      }) as unknown as typeof fetch;
      const outcome = await provision.inviteIntoProduct(db, agent.id, "pampas", { fetchImpl });
      expect(outcome).toEqual({ app: "pampas", status: "linked", detail: "created by the product" });
      expect(
        verifyMemberInvitation({ raw: sent!.raw, headers: sent!.headers, secret: PAMPAS_SECRET, app: "pampas", nowSec: Date.now() / 1000 }),
      ).toMatchObject({ ok: true, invitation: { kind: "agent", role: "member" } });

      // A person granted Pampas gets no invitation at all: they are made at first sign-in, as before.
      let calls = 0;
      const never = (async () => {
        calls += 1;
        return new Response("{}", { status: 200 });
      }) as unknown as typeof fetch;
      await grants.grantApp(db, { identityId: ownerId, app: "pampas", role: "member", actorIdentityId: ownerId });
      const personOutcome = await provision.inviteIntoProduct(db, ownerId, "pampas", { fetchImpl: never });
      expect(personOutcome).toEqual({ app: "pampas", status: "not_supported" });
      expect(calls).toBe(0);
    });

    it("attack B1: an address held by a person in the product is refused, and nothing is linked", async () => {
      const outcome = await provision.inviteIntoProduct(db, foxTwo, "fennec", {
        fetchImpl: answering({ status: "conflict", externalUserId: null }),
      });
      expect(outcome.status).toBe("failed");
      // Until the shared schema admits `conflict`, the answer fails to parse;
      // after, it is read as the refusal it is. Either way nothing is linked.
      const conflictParses = memberInvitationResultSchema.safeParse({ status: "conflict", externalUserId: null }).success;
      expect(outcome.detail).toBe(
        conflictParses ? provision.AGENT_ADDRESS_HELD : "the product's answer did not parse",
      );
      expect(await linksIn(foxTwo)).toEqual([]);
    });

    it("attack B1: an agent answered as an invited person is not linked to the id that came back", async () => {
      const outcome = await provision.inviteIntoProduct(db, foxTwo, "fennec", {
        fetchImpl: answering({ status: "invited", externalUserId: "usr_some_human" }),
      });
      expect(outcome.status).toBe("failed");
      expect(await linksIn(foxTwo)).toEqual([]);
    });

    it("attack B1: linkAppIdentity refuses an agent unless the product created or confirmed the account", async () => {
      for (const provisionResult of [undefined, "invited", "conflict"]) {
        await expect(
          grants.linkAppIdentity(db, { identityId: foxTwo, app: "fennec", externalUserId: "usr_some_human", provisionResult }),
        ).rejects.toMatchObject({ code: "agent_link_unconfirmed" });
      }
      expect(await linksIn(foxTwo)).toEqual([]);
    });

    it("S3: an agent may hold no management role at all, not even member", async () => {
      for (const role of ["member", "owner"]) {
        await expect(
          grants.grantApp(db, { identityId: foxTwo, app: "management", role, actorIdentityId: ownerId }),
        ).rejects.toMatchObject({ code: "agent_no_management" });
      }
    });

    it("S4: an agent cannot be moved out of the home org", async () => {
      await expect(identitiesSvc.moveIdentityToOrg(db, foxTwo, clientOrgId, ownerId)).rejects.toMatchObject({
        code: "identity_is_agent",
      });
      const [row] = await db.select().from(schema.identities).where(orm.eq(schema.identities.id, foxTwo));
      expect(row?.orgId).toBe(homeOrgId);
    });
  });

  describe("the MCP activity page names the caller", () => {
    it("resolves a management row by idn_ id and a product row through app_identities", async () => {
      const callers = await events.resolveCallers(db, [
        { app: "management", identityRef: agentId },
        { app: "fennec", identityRef: "usr_fox_agent" },
        { app: "fennec", identityRef: "usr_unknown" },
        { app: "recall", identityRef: "usr_fox_agent" },
      ]);
      const fox = { identityId: agentId, name: "Fox", email: agentEmail, kind: "agent" };
      expect(callers.get(`management:${agentId}`)).toEqual(fox);
      expect(callers.get("fennec:usr_fox_agent")).toEqual(fox);
      // Unlinked, and the same id in an app it is not linked in: shown raw.
      expect(callers.has("fennec:usr_unknown")).toBe(false);
      expect(callers.has("recall:usr_fox_agent")).toBe(false);
    });
  });
});
