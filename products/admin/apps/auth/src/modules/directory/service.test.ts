import { beforeAll, describe, expect, it, vi } from "vitest";
import type { DirectoryAction } from "@codefox/shared/directory/plan.ts";
import { resetEnvCacheForTests } from "@/config/env";
import { decryptSecret } from "@/common/crypto";
import { directoryConnections } from "@/db/schema";
import { GrantRefused } from "@/modules/grants/service";
import { IdentityRefused } from "@/modules/identities/service";
import { admitPlan, connectDirectory, executeActions, type DirectoryPorts } from "./service";
import { exchangeGoogleDirectoryCode, googleDirectoryConsentUrl } from "./google-oauth";

vi.mock("@/db/client", () => ({ db: {} }));

beforeAll(() => {
  process.env.DATABASE_URL = "postgres://auth:auth@localhost:5432/codefox_auth";
  process.env.APP_SECRET = "0123456789abcdef0123456789abcdef";
  process.env.HOME_ORG_ID = "org_codefox";
  resetEnvCacheForTests();
});

describe("admitPlan — this service's invariants on top of the shared planner", () => {
  it("skips grants of home-org-only apps to a client org as one cross_org_app problem per app", () => {
    const actions: DirectoryAction[] = [
      { kind: "grant", email: "a@acme.test", app: "fennec", role: "member" },
      { kind: "grant", email: "b@acme.test", app: "fennec", role: "member" },
      { kind: "grant", email: "a@acme.test", app: "recall", role: "member" },
    ];
    const admitted = admitPlan({ actions, problems: [] }, { orgKind: "client", otherOrgEmails: new Set() });
    expect(admitted.actions).toEqual([{ kind: "grant", email: "a@acme.test", app: "recall", role: "member" }]);
    expect(admitted.problems).toEqual([
      { code: "cross_org_app", ref: "fennec", detail: expect.stringContaining("2 grants skipped") },
    ]);
  });

  it("lets the home org hold them", () => {
    const actions: DirectoryAction[] = [{ kind: "grant", email: "a@codefox.test", app: "fennec", role: "member" }];
    expect(admitPlan({ actions, problems: [] }, { orgKind: "home", otherOrgEmails: new Set() }).actions).toEqual(actions);
  });

  it("drops a create left with no grant, and never touches a person in another org", () => {
    const actions: DirectoryAction[] = [
      { kind: "create", email: "c@acme.test", name: "C", subject: "s-c" },
      { kind: "grant", email: "c@acme.test", app: "fennec", role: "member" },
      { kind: "create", email: "d@acme.test", name: "D", subject: "s-d" },
      { kind: "grant", email: "d@acme.test", app: "recall", role: "member" },
    ];
    const admitted = admitPlan({ actions, problems: [] }, { orgKind: "client", otherOrgEmails: new Set(["d@acme.test"]) });
    expect(admitted.actions).toEqual([]);
    expect(admitted.problems.map((p) => p.code).sort()).toEqual(["cross_org_app", "email_in_other_org"]);
  });
});

describe("admitPlan never lets a directory touch an agent", () => {
  it("drops every action on an agent's address — link, suspend, grant, revoke — and says why", () => {
    // A directory user who shares the agent's address: binding their subject
    // would let their Microsoft account sign in as the agent, and a suspend
    // would cut off a principal no directory ever knew.
    const fox = "fox@agents.codefox.test";
    const actions: DirectoryAction[] = [
      { kind: "link_subject", email: fox, subject: "s-fox" },
      { kind: "suspend", email: fox },
      { kind: "grant", email: fox, app: "fennec", role: "admin" },
      { kind: "revoke", email: fox, app: "recall" },
      { kind: "grant", email: "a@codefox.test", app: "fennec", role: "member" },
    ];
    const admitted = admitPlan(
      { actions, problems: [] },
      { orgKind: "home", otherOrgEmails: new Set(), agentEmails: new Set([fox]) },
    );
    expect(admitted.actions).toEqual([{ kind: "grant", email: "a@codefox.test", app: "fennec", role: "member" }]);
    expect(admitted.problems).toEqual([{ code: "agent_identity", ref: fox, detail: expect.stringContaining("agent") }]);
  });
});

describe("executeActions maps each action to the existing service", () => {
  function fakePorts(overrides: Partial<DirectoryPorts> = {}) {
    const calls: string[] = [];
    const ports: DirectoryPorts = {
      createPerson: async ({ email }) => {
        calls.push(`create ${email}`);
        return `idn_${email[0]}`;
      },
      linkSubject: async (id, subject) => void calls.push(`link ${id} ${subject}`),
      grant: async (id, app, role, ruleId) => {
        calls.push(`grant ${id} ${app}:${role} ${ruleId}`);
        return "granted";
      },
      revoke: async (id, app) => void calls.push(`revoke ${id} ${app}`),
      suspend: async (id) => void calls.push(`suspend ${id}`),
      reactivate: async (id) => void calls.push(`reactivate ${id}`),
      ...overrides,
    };
    return { ports, calls };
  }

  it("runs every kind, with the grant recorded against its rule", async () => {
    const { ports, calls } = fakePorts();
    const result = await executeActions(
      ports,
      [
        { kind: "create", email: "new@acme.test", name: "New", subject: "s-new" },
        { kind: "grant", email: "new@acme.test", app: "recall", role: "member" },
        { kind: "link_subject", email: "old@acme.test", subject: "s-old" },
        { kind: "reactivate", email: "old@acme.test" },
        { kind: "revoke", email: "old@acme.test", app: "communications" },
        { kind: "suspend", email: "gone@acme.test" },
      ],
      {
        idByEmail: new Map([["old@acme.test", "idn_old"], ["gone@acme.test", "idn_gone"]]),
        ruleFor: () => "drl_1",
      },
    );
    expect(calls).toEqual([
      "create new@acme.test",
      "grant idn_n recall:member drl_1",
      "link idn_old s-old",
      "reactivate idn_old",
      "revoke idn_old communications",
      "suspend idn_gone",
    ]);
    expect(result.applied).toHaveLength(6);
    expect(result.granted).toEqual([{ email: "new@acme.test", identityId: "idn_n", app: "recall" }]);
  });

  it("lists a role change for re-invitation, and leaves an unchanged grant out", async () => {
    const outcomes = { "idn_a": "role_changed", "idn_b": "unchanged" } as const;
    const { ports } = fakePorts({ grant: async (id) => outcomes[id as keyof typeof outcomes] });
    const result = await executeActions(
      ports,
      [
        { kind: "grant", email: "a@acme.test", app: "fennec", role: "manager" },
        { kind: "grant", email: "b@acme.test", app: "fennec", role: "member" },
      ],
      { idByEmail: new Map([["a@acme.test", "idn_a"], ["b@acme.test", "idn_b"]]), ruleFor: () => null },
    );
    expect(result.granted).toEqual([{ email: "a@acme.test", identityId: "idn_a", app: "fennec" }]);
  });

  it("reports a refusal and skips the rest of a person whose create failed", async () => {
    const { ports, calls } = fakePorts({
      createPerson: async () => {
        throw new IdentityRefused("subject_taken", "that entra account is already linked to another identity.");
      },
      revoke: async () => {
        throw new GrantRefused("grant_not_found", "no live recall grant for this identity.");
      },
    });
    const result = await executeActions(
      ports,
      [
        { kind: "create", email: "x@acme.test", name: "X", subject: "s-x" },
        { kind: "grant", email: "x@acme.test", app: "recall", role: "member" },
        { kind: "revoke", email: "y@acme.test", app: "recall" },
      ],
      { idByEmail: new Map([["y@acme.test", "idn_y"]]), ruleFor: () => null },
    );
    expect(calls).toEqual([]);
    expect(result.applied).toEqual([]);
    expect(result.problems.map((p) => [p.code, p.ref])).toEqual([
      ["refused", "x@acme.test"],
      ["refused", "y@acme.test"],
    ]);
  });

  it("lets anything that is not a refusal through — a bug is not a report line", async () => {
    const { ports } = fakePorts({ suspend: async () => { throw new Error("boom"); } });
    await expect(
      executeActions(ports, [{ kind: "suspend", email: "z@acme.test" }], { idByEmail: new Map([["z@acme.test", "idn_z"]]), ruleFor: () => null }),
    ).rejects.toThrow("boom");
  });
});

describe("the stored Google credential", () => {
  it("is never the plaintext refresh token, and opens only under the directory key", async () => {
    const inserted: Array<{ table: unknown; values: Record<string, unknown> }> = [];
    const tx = { insert: (table: unknown) => ({ values: async (values: Record<string, unknown>) => void inserted.push({ table, values }) }) };
    const db = {
      select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ id: "org_acme" }] }) }) }),
      transaction: async (fn: (t: typeof tx) => Promise<void>) => fn(tx),
    };
    const refreshToken = "1//refresh-token-plaintext";

    await connectDirectory(db as never, {
      orgId: "org_acme",
      provider: "google",
      tenantId: "C0abc",
      refreshToken,
      actorIdentityId: "idn_owner",
    });

    const row = inserted.find((i) => i.table === directoryConnections)!.values;
    expect(row.credentialEncrypted).not.toBe(refreshToken);
    expect(String(row.credentialEncrypted)).not.toContain("refresh-token");
    expect(row.keyVersion).toBe(1);
    expect(decryptSecret(row.credentialEncrypted as string, "directory", 1)).toBe(refreshToken);
    expect(() => decryptSecret(row.credentialEncrypted as string, "link", 1)).toThrow();
    // Nor does the audit row carry it.
    expect(JSON.stringify(inserted.filter((i) => i.table !== directoryConnections).map((i) => i.values))).not.toContain("refresh-token");
  });

  it("is absent for Entra, which reads with Admin's own registration", async () => {
    const inserted: Record<string, unknown>[] = [];
    const tx = { insert: () => ({ values: async (values: Record<string, unknown>) => void inserted.push(values) }) };
    const db = {
      select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ id: "org_acme" }] }) }) }),
      transaction: async (fn: (t: typeof tx) => Promise<void>) => fn(tx),
    };
    await connectDirectory(db as never, { orgId: "org_acme", provider: "entra", tenantId: "t", refreshToken: null, actorIdentityId: null });
    expect(inserted[0]).toMatchObject({ credentialEncrypted: null, keyVersion: null });
  });
});

describe("the Google directory consent", () => {
  const client = { clientId: "cid", clientSecret: "secret", redirectUri: "https://admin.test/api/directory/google/callback" };

  it("asks for the read-only directory scopes, offline, with a fresh consent", () => {
    const url = new URL(googleDirectoryConsentUrl(client, "st"));
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("scope")).toContain("admin.directory.user.readonly");
    expect(url.searchParams.get("redirect_uri")).toBe(client.redirectUri);
    expect(url.searchParams.get("state")).toBe("st");
  });

  it("refuses an exchange that returns no refresh token — there would be nothing to sync with", async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({ access_token: "at" }), { status: 200 })) as unknown as typeof fetch;
    await expect(exchangeGoogleDirectoryCode(client, "code", fetchImpl)).rejects.toThrow("no refresh token");
  });
});
