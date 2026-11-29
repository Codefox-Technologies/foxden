import { describe, expect, it } from "vitest";
import {
  planDirectorySync,
  type CurrentPerson,
  type DirectoryAction,
  type DirectoryRule,
  type DirectorySnapshot,
  type DirectoryUser,
} from "../src/directory/index.ts";

function snapshot(users: DirectoryUser[], groups: DirectorySnapshot["groups"] = []): DirectorySnapshot {
  return { provider: "entra", tenantId: "t", verifiedDomains: ["acme.com"], users, groups };
}
const user = (subject: string, email: string, active = true): DirectoryUser => ({ subject, email, name: subject, active });
const person = (email: string, over: Partial<CurrentPerson> = {}): CurrentPerson => ({
  email,
  subject: null,
  status: "active",
  suspendedByDirectory: false,
  grants: [],
  ...over,
});

/** Apply a plan the way a consumer would, to prove the second run is empty. */
function apply(current: CurrentPerson[], actions: DirectoryAction[]): CurrentPerson[] {
  const people = new Map(current.map((p) => [p.email, structuredClone(p)]));
  for (const a of actions) {
    if (a.kind === "create") {
      people.set(a.email, person(a.email, { subject: a.subject }));
      continue;
    }
    const p = people.get(a.email)!;
    if (a.kind === "link_subject") p.subject = a.subject;
    if (a.kind === "grant") p.grants = [...p.grants.filter((g) => g.app !== a.app), { app: a.app, role: a.role, ruleSourced: true }];
    if (a.kind === "revoke") p.grants = p.grants.filter((g) => g.app !== a.app);
    if (a.kind === "suspend") Object.assign(p, { status: "suspended", suspendedByDirectory: true });
    if (a.kind === "reactivate") Object.assign(p, { status: "active", suspendedByDirectory: false });
  }
  return [...people.values()];
}

const eng = { id: "eng", name: "Engineering", memberSubjects: ["u1"] };
const rules: DirectoryRule[] = [
  { groupId: "eng", app: "recall", role: "admin" },
  { groupId: "*", app: "recall", role: "member" },
  { groupId: "*", app: "fennec", role: "member" },
];

describe("planDirectorySync", () => {
  it("creates, grants (first rule wins), and a second run on the result is empty", () => {
    const snap = snapshot([user("u1", "ada@acme.com"), user("u2", "bob@acme.com"), user("u3", "cy@acme.com", false)], [eng]);
    const first = planDirectorySync({ snapshot: snap, rules, current: [] });
    expect(first.problems).toEqual([]);
    expect(first.actions).toEqual([
      { kind: "create", email: "ada@acme.com", name: "u1", subject: "u1" },
      { kind: "grant", email: "ada@acme.com", app: "recall", role: "admin" },
      { kind: "grant", email: "ada@acme.com", app: "fennec", role: "member" },
      { kind: "create", email: "bob@acme.com", name: "u2", subject: "u2" },
      { kind: "grant", email: "bob@acme.com", app: "recall", role: "member" },
      { kind: "grant", email: "bob@acme.com", app: "fennec", role: "member" },
      // cy is disabled: nobody is created for an inactive user.
    ]);
    const second = planDirectorySync({ snapshot: snap, rules, current: apply([], first.actions) });
    expect(second).toEqual({ actions: [], problems: [] });
  });

  it("matches an existing person by email (any case) instead of duplicating them", () => {
    const current = [person("Ada@Acme.com ", { grants: [{ app: "recall", role: "admin", ruleSourced: true }] })];
    const plan = planDirectorySync({ snapshot: snapshot([user("u1", "ada@acme.com")], [eng]), rules, current });
    expect(plan.actions).toEqual([
      { kind: "link_subject", email: "ada@acme.com", subject: "u1" },
      { kind: "grant", email: "ada@acme.com", app: "fennec", role: "member" },
    ]);
  });

  it("suspends a bound person the directory disabled, and one it dropped", () => {
    const current = [
      person("ada@acme.com", { subject: "u1" }),
      person("gone@acme.com", { subject: "u9" }),
      person("manual@acme.com"), // never bound: the directory does not speak for them
    ];
    const snap = snapshot([user("u1", "ada@acme.com", false)]);
    const plan = planDirectorySync({ snapshot: snap, rules, current });
    expect(plan.actions).toEqual([
      { kind: "suspend", email: "ada@acme.com" },
      { kind: "suspend", email: "gone@acme.com" },
    ]);
    expect(planDirectorySync({ snapshot: snap, rules, current: apply(current, plan.actions) }).actions).toEqual([]);
  });

  it("reactivates only a suspension the directory made", () => {
    const snap = snapshot([user("u1", "ada@acme.com"), user("u2", "bob@acme.com")]);
    const current = [
      person("ada@acme.com", { subject: "u1", status: "suspended", suspendedByDirectory: true }),
      person("bob@acme.com", { subject: "u2", status: "suspended", suspendedByDirectory: false }),
    ];
    const plan = planDirectorySync({ snapshot: snap, rules: [], current });
    expect(plan.actions).toEqual([{ kind: "reactivate", email: "ada@acme.com" }]);
  });

  it("group removal revokes the rule grant and leaves the manual grant", () => {
    const current = [
      person("ada@acme.com", {
        subject: "u1",
        grants: [
          { app: "recall", role: "admin", ruleSourced: true },
          { app: "pampas", role: "admin", ruleSourced: false },
        ],
      }),
    ];
    const noLongerInEng = snapshot([user("u1", "ada@acme.com")], [{ ...eng, memberSubjects: [] }]);
    const plan = planDirectorySync({
      snapshot: noLongerInEng,
      rules: [{ groupId: "eng", app: "recall", role: "admin" }],
      current,
    });
    expect(plan.actions).toEqual([{ kind: "revoke", email: "ada@acme.com", app: "recall" }]);
  });

  it("a manual grant in an app wins over a rule for that app", () => {
    const current = [person("ada@acme.com", { subject: "u1", grants: [{ app: "recall", role: "member", ruleSourced: false }] })];
    const plan = planDirectorySync({ snapshot: snapshot([user("u1", "ada@acme.com")], [eng]), rules, current });
    expect(plan.actions).toEqual([{ kind: "grant", email: "ada@acme.com", app: "fennec", role: "member" }]);
  });

  it("two directory users with one address (mixed case) are a problem, not two people", () => {
    const current = [person("ada@acme.com", { grants: [{ app: "recall", role: "member", ruleSourced: true }] })];
    const plan = planDirectorySync({
      snapshot: snapshot([user("u1", "Ada@acme.com"), user("u2", "ada@ACME.com"), user("u3", "bob@acme.com")]),
      rules,
      current,
    });
    expect(plan.problems).toEqual([
      { code: "duplicate_email_in_directory", ref: "ada@acme.com", detail: "2 directory users share this address" },
    ]);
    expect(plan.actions.filter((a) => a.email === "ada@acme.com")).toEqual([]);
    expect(plan.actions.some((a) => a.kind === "create" && a.email === "bob@acme.com")).toBe(true);
  });

  it("refuses to bind a subject for an unverified domain (a tenant claiming someone else's address)", () => {
    const current = [person("ceo@victim.com", { grants: [{ app: "fennec", role: "admin", ruleSourced: false }] })];
    const plan = planDirectorySync({ snapshot: snapshot([user("u1", "ceo@victim.com")]), rules, current });
    expect(plan.actions).toEqual([]);
    expect(plan.problems.map((p) => [p.code, p.ref])).toEqual([["unverified_domain", "ceo@victim.com"]]);
  });

  it("skips a freemail address even if the tenant somehow lists the domain", () => {
    const snap = { ...snapshot([user("u1", "ada@gmail.com")]), verifiedDomains: ["gmail.com"] };
    const plan = planDirectorySync({ snapshot: snap, rules, current: [] });
    expect(plan.actions).toEqual([]);
    expect(plan.problems.map((p) => p.code)).toEqual(["freemail_domain"]);
  });

  it("refuses to rebind a person already bound to another subject", () => {
    const current = [person("ada@acme.com", { subject: "old" })];
    const plan = planDirectorySync({ snapshot: snapshot([user("new", "ada@acme.com")]), rules, current });
    expect(plan.actions).toEqual([]);
    expect(plan.problems.map((p) => p.code)).toEqual(["existing_link_conflict"]);
  });

  it("refuses to create a second person for a subject whose address changed", () => {
    const current = [person("ada@acme.com", { subject: "u1", grants: [{ app: "recall", role: "member", ruleSourced: true }] })];
    const plan = planDirectorySync({ snapshot: snapshot([user("u1", "ada.l@acme.com")]), rules, current });
    // Neither a create for the new address nor a suspend/revoke for the old one.
    expect(plan.actions).toEqual([]);
    expect(plan.problems.map((p) => [p.code, p.ref])).toEqual([["existing_link_conflict", "ada.l@acme.com"]]);
  });

  it("refuses an unknown role and freezes that app rather than revoking what it gave", () => {
    const current = [person("ada@acme.com", { subject: "u1", grants: [{ app: "fennec", role: "member", ruleSourced: true }] })];
    const plan = planDirectorySync({
      snapshot: snapshot([user("u1", "ada@acme.com")]),
      // `owner` is Admin's word, not Fennec's: never mapped, refused.
      rules: [{ groupId: "*", app: "fennec", role: "owner" }],
      current,
    });
    expect(plan.actions).toEqual([]);
    expect(plan.problems.map((p) => [p.code, p.ref])).toEqual([["role_unknown", "fennec:owner"]]);
  });
});
