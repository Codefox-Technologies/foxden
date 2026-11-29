import { beforeEach, describe, expect, it, vi } from "vitest";

const box = vi.hoisted(() => ({
  url: null as string | null,
  patch: vi.fn(async (_actor: unknown, _id: string, _patch: unknown): Promise<{ status: string }> => ({ status: "ok" })),
}));

vi.mock("@/lib/db/client", () => ({ db: {}, sql: {} }));
vi.mock("@/lib/access/feed", () => ({ liveGrants: async () => new Map() }));
vi.mock("@/lib/config/env", async (original) => ({ ...(await original<typeof import("@/lib/config/env")>()), peopleAdminUrl: () => box.url }));
vi.mock("./users", () => ({ patchUser: box.patch }));

const { capePeoplePort, capeRoleFromGrant, foldCodefoxSignIn, peopleDoorRefusal, syncPeopleFromAdmin } = await import("./people-from-admin");

const ADMIN_PEOPLE = "https://admin.example.com/people";
const author = { via: "codefox-admin" };
const member = (id: string, role: "admin" | "member", teamLead = false, disabledAt: Date | null = null) => ({ id, role, teamLead, disabledAt });
const port = (members: ReturnType<typeof member>[], grants: Record<string, { role: string; grantedAt?: string }>) => ({
  ...capePeoplePort,
  listMembers: async () => members,
  liveGrants: async () => new Map(Object.entries(grants).map(([id, g]) => [id, { role: g.role, grantedAt: g.grantedAt ?? "2026-11-01T00:00:00Z" }])),
  logger: { warn: vi.fn() },
});

beforeEach(() => {
  box.url = null;
  box.patch.mockReset();
  box.patch.mockImplementation(async () => ({ status: "ok" }));
});

describe("PEOPLE_MANAGED_BY=admin: what Admin's Cape grant word means here", () => {
  it("admin is a Cape admin, lead a team lead, member an agent, and any other word changes nobody", () => {
    expect(capeRoleFromGrant("admin")).toEqual({ role: "admin", teamLead: false, product: "admin" });
    expect(capeRoleFromGrant("lead")).toEqual({ role: "member", teamLead: true, product: "lead" });
    expect(capeRoleFromGrant("member")).toEqual({ role: "member", teamLead: false, product: "agent" });
    for (const word of ["team_lead", "manager", "owner", "Admin", "Lead", "", null, undefined]) expect(capeRoleFromGrant(word)).toBeNull();
  });
});

describe("the local people doors", () => {
  it("are open while Cape manages its people", () => {
    expect(peopleDoorRefusal()).toBeNull();
  });
  it("refuse 409 with the sentence naming Admin's People page while Admin does", async () => {
    box.url = ADMIN_PEOPLE;
    const res = peopleDoorRefusal()!;
    expect(res.status).toBe(409);
    const body = await res.json() as { code: string; message: string };
    expect(body.code).toBe("people_managed_in_admin");
    expect(body.message).toContain(ADMIN_PEOPLE);
    expect(body.message).toContain("Foxden Admin");
  });
});

describe("at a Codefox sign-in", () => {
  it("changes nothing while Cape manages its people", async () => {
    await foldCodefoxSignIn("usr_a", "admin");
    expect(box.patch).not.toHaveBeenCalled();
  });
  it("makes the assertion's app_role the row, through Settings → People' own service, authored by Codefox Admin", async () => {
    box.url = ADMIN_PEOPLE;
    await foldCodefoxSignIn("usr_a", "admin");
    expect(box.patch).toHaveBeenCalledWith(author, "usr_a", { role: "admin" });
    await foldCodefoxSignIn("usr_b", "member");
    expect(box.patch).toHaveBeenLastCalledWith(author, "usr_b", { role: "agent" });
    // Admin's "Team lead" for Cape is the word `lead`.
    await foldCodefoxSignIn("usr_c", "lead");
    expect(box.patch).toHaveBeenLastCalledWith(author, "usr_c", { role: "lead" });
  });
  it("an unknown or missing word changes nobody", async () => {
    box.url = ADMIN_PEOPLE;
    await foldCodefoxSignIn("usr_a", "team_lead");
    await foldCodefoxSignIn("usr_a", null);
    expect(box.patch).not.toHaveBeenCalled();
  });
  it("the last-admin rule keeps the row and does not fail the sign-in", async () => {
    box.url = ADMIN_PEOPLE;
    box.patch.mockImplementation(async () => ({ status: "last_admin" }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(foldCodefoxSignIn("usr_a", "member")).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("kept usr_a's role"));
    warn.mockRestore();
  });
});

describe("the engine's periodic fold", () => {
  it("does nothing while Cape manages its people", async () => {
    expect(await syncPeopleFromAdmin(port([member("usr_a", "member")], { usr_a: { role: "admin" } }))).toBeNull();
    expect(box.patch).not.toHaveBeenCalled();
  });

  it("brings each role to Admin's word, promotions first, leaving agreement and the ungranted alone", async () => {
    box.url = ADMIN_PEOPLE;
    const result = await syncPeopleFromAdmin(port(
      [member("usr_old", "admin"), member("usr_lead", "member", true), member("usr_agent", "member"), member("usr_new", "member"), member("usr_nogrant", "admin")],
      { usr_old: { role: "member" }, usr_lead: { role: "member" }, usr_agent: { role: "member" }, usr_new: { role: "admin" }, usr_ghost: { role: "admin" } },
    ));
    expect(result).toEqual({ changed: 3, refused: 0, reactivated: 0 });
    // Admin moving the admin badge is not refused as removing the last admin: the promotion goes first.
    expect(box.patch.mock.calls.map(([, id, patch]) => [id, patch])).toEqual([
      ["usr_new", { role: "admin" }],
      ["usr_old", { role: "agent" }],
      ["usr_lead", { role: "agent" }],
    ]);
  });

  it("makes an agent Admin calls a team lead one, and leaves a lead Admin still calls one alone", async () => {
    box.url = ADMIN_PEOPLE;
    const result = await syncPeopleFromAdmin(port(
      [member("usr_lead", "member", true), member("usr_agent", "member")],
      { usr_lead: { role: "lead" }, usr_agent: { role: "lead" } },
    ));
    expect(result).toEqual({ changed: 1, refused: 0, reactivated: 0 });
    expect(box.patch.mock.calls.map(([, id, patch]) => [id, patch])).toEqual([["usr_agent", { role: "lead" }]]);
  });

  it("counts a refusal and goes on", async () => {
    box.url = ADMIN_PEOPLE;
    box.patch.mockImplementation(async (_a, id) => ({ status: id === "usr_only" ? "last_admin" : "ok" }));
    const p = port([member("usr_only", "admin"), member("usr_b", "member")], { usr_only: { role: "member" }, usr_b: { role: "admin" } });
    // usr_b is promoted first, so usr_only is no longer the last admin in a real database; here the service says no anyway.
    expect(await syncPeopleFromAdmin(p)).toEqual({ changed: 1, refused: 1, reactivated: 0 });
    expect(p.logger.warn).toHaveBeenCalledOnce();
  });

  it("switches back on a person Cape deactivated only for a grant given after the deactivation", async () => {
    box.url = ADMIN_PEOPLE;
    const off = new Date("2026-10-15T00:00:00Z");
    const result = await syncPeopleFromAdmin(port(
      [member("usr_later", "member", false, off), member("usr_older", "member", false, off), member("usr_unknown", "member", false, off)],
      { usr_later: { role: "member", grantedAt: "2026-10-20T00:00:00Z" }, usr_older: { role: "member", grantedAt: "2026-10-01T00:00:00Z" },
        usr_unknown: { role: "supervisor", grantedAt: "2026-10-20T00:00:00Z" } },
    ));
    expect(result).toEqual({ changed: 0, refused: 0, reactivated: 1 });
    expect(box.patch).toHaveBeenCalledWith(author, "usr_later", { active: true });
    expect(box.patch).toHaveBeenCalledTimes(1);
  });
});
