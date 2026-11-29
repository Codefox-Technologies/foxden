import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ACCESS_SETTINGS_IA,
  SETTINGS_GROUPS,
  SETTINGS_PAGE_NAMES,
  settingsGroupLabel,
  LINK_SHARING_COPY,
  MEMBERSHIP_COPY,
  MEMBER_STATUSES,
  ORGANIZATION_COPY,
  ROLES,
  ROLE_COPY,
  SHARE_GRANT_COPY,
  SPACE_MEMBERSHIP_COPY,
  SPACE_RIGHTS,
  SPACE_RIGHT_COPY,
  STATUS_COPY,
  VISIBILITY_COPY,
  VISIBILITY_ORDER,
  activeAdmins,
  canChangeRole,
  canSetActive,
  canSetSpaceRight,
  canView,
  canViewWithGrants,
  centralDirectory,
  effectiveVisibility,
  hasHumanManager,
  includesEmail,
  isLastActiveAdmin,
  isLastHumanManager,
  isLinkLive,
  isParticipant,
  isRole,
  isRowLocked,
  isSpaceRight,
  isVisibility,
  memberStatus,
  spaceRightFor,
  spaceRightIncludes,
  visibleVisibilitiesFor,
  type LinkGrant,
  type Member,
  type Shareable,
  type SpaceMember,
  type SpaceRight,
  type Viewer,
  type Visibility,
} from "../src/access/index.ts";

const OWNER = "usr_owner";
const ADMIN = "usr_admin";
const MEMBER = "usr_member";

function viewer(id: string | undefined, role: "admin" | "member", email?: string): Viewer {
  return { id, role, email };
}

function item(visibility: string | null, participants: string[] = []): Shareable {
  return { visibility, ownerId: OWNER, participantEmails: participants };
}

describe("visibility ladder", () => {
  it("orders widest first", () => {
    expect(VISIBILITY_ORDER).toEqual(["org", "admins", "private"]);
  });

  it("recognises exactly the three levels", () => {
    for (const v of VISIBILITY_ORDER) expect(isVisibility(v)).toBe(true);
    for (const junk of ["", "org ", "ORG", "public", null, undefined, 2]) {
      expect(isVisibility(junk)).toBe(false);
    }
  });

  it("folds legacy NULL to org, preserving Arctic's pre-column reading", () => {
    // Arctic's own visibilityOf has always read NULL as org-visible. Tightening
    // that fold would retroactively hide every meeting imported before the
    // column existed, from the whole org, on deploy day.
    expect(effectiveVisibility(null)).toBe("org");
    expect(effectiveVisibility(undefined)).toBe("org");
    expect(effectiveVisibility("nonsense")).toBe("org");
  });

  it("lets a caller with no legacy era choose a tighter floor", () => {
    expect(effectiveVisibility(null, "private")).toBe("private");
    expect(effectiveVisibility("admins", "private")).toBe("admins");
  });
});

describe("sharing arms — shares and links", () => {
  const NOW = 1_000_000;
  const link = (expiresAt: number | null, token = "tok_live"): LinkGrant => ({ token, expiresAt });

  describe("includesEmail", () => {
    it("matches case- and whitespace-insensitively, and never matches nothing", () => {
      expect(includesEmail(["ada@x.com"], "ADA@x.com")).toBe(true);
      expect(includesEmail([" Ada@x.com "], "ada@x.com")).toBe(true);
      expect(includesEmail(["ada@x.com"], "bob@x.com")).toBe(false);
      // A missing or empty needle is never a member of any list — fail closed.
      for (const junk of [null, undefined, "", "   "]) {
        expect(includesEmail(["ada@x.com"], junk)).toBe(false);
      }
      expect(includesEmail(null, "ada@x.com")).toBe(false);
    });
  });

  describe("isLinkLive", () => {
    it("is live with no expiry, dead once expiry is reached", () => {
      expect(isLinkLive(link(null), NOW)).toBe(true);
      expect(isLinkLive(link(NOW + 1), NOW)).toBe(true);
      // Expiry is a death instant, not a grace second: equal is already too late.
      expect(isLinkLive(link(NOW), NOW)).toBe(false);
      expect(isLinkLive(link(NOW - 1), NOW)).toBe(false);
    });

    it("treats a missing link or empty token as no access", () => {
      expect(isLinkLive(null, NOW)).toBe(false);
      expect(isLinkLive(undefined, NOW)).toBe(false);
      expect(isLinkLive(link(null, ""), NOW)).toBe(false);
    });
  });

  describe("canViewWithGrants", () => {
    const anon = viewer(undefined, "member");
    const stranger = viewer("usr_s", "member", "stranger@other.com");
    const bystandingAdmin = viewer(ADMIN, "admin", "admin@acme.com");

    it("keeps the ladder: an org item is visible to anyone with no grants at all", () => {
      expect(canViewWithGrants(item("org"), anon, { nowMs: NOW })).toBe(true);
    });

    it("grants a private item to the address it is shared with, and no other", () => {
      const doc = item("private");
      const ctx = { sharedEmails: ["stranger@OTHER.com"], nowMs: NOW };
      expect(canViewWithGrants(doc, stranger, ctx)).toBe(true);
      expect(canViewWithGrants(doc, viewer("usr_x", "member", "nobody@x.com"), ctx)).toBe(false);
    });

    it("opens a private item to anyone holding a live link, ignoring identity", () => {
      const doc = item("private");
      expect(canViewWithGrants(doc, anon, { link: link(NOW + 10), nowMs: NOW })).toBe(true);
      // An expired link is not a key.
      expect(canViewWithGrants(doc, anon, { link: link(NOW - 10), nowMs: NOW })).toBe(false);
    });

    it("still excludes a bystanding admin from a private item — no grant, no entry", () => {
      // The invariant the whole model protects: shares and links widen view to
      // *named* people and link holders, never re-admit the admin the label
      // deliberately shut out.
      expect(canViewWithGrants(item("private"), bystandingAdmin, { nowMs: NOW })).toBe(false);
      // ...and adding an unrelated share for someone else does not change that.
      expect(
        canViewWithGrants(item("private"), bystandingAdmin, {
          sharedEmails: ["stranger@other.com"],
          nowMs: NOW,
        }),
      ).toBe(false);
    });

    it("forwards the legacy fallback to the ladder", () => {
      // A pre-column row with a private floor is not org-visible to a stranger.
      expect(canViewWithGrants(item(null), stranger, { nowMs: NOW }, "private")).toBe(false);
      expect(canViewWithGrants(item(null), stranger, { nowMs: NOW }, "org")).toBe(true);
    });
  });

  describe("copy", () => {
    it("states the reader-only and anyone-with-link promises the arms keep", () => {
      // These two sentences are the ones a user relies on; assert they exist and
      // say what the code enforces, so a copy edit that softens them is caught.
      for (const note of Object.values(SHARE_GRANT_COPY.readerNote)) {
        expect(note.toLowerCase()).toContain("view access only");
      }
      expect(LINK_SHARING_COPY.anyoneNote.toLowerCase()).toContain("without signing in");
      // Behind a server password the link cannot promise no sign-in at all.
      expect(LINK_SHARING_COPY.gatedNote.toLowerCase()).not.toContain("without signing in");
      expect(LINK_SHARING_COPY.gatedNote.toLowerCase()).toContain("password");
    });

    it("gives each product its own reader note", () => {
      // Corsac's signing words never reach an Arctic meeting.
      expect(SHARE_GRANT_COPY.readerNote.arctic).not.toMatch(/signer/i);
      expect(SHARE_GRANT_COPY.readerNote.corsac).toMatch(/signer/i);
    });
  });
});

describe("canView — the full matrix", () => {
  // Five viewer kinds × three levels. Written out rather than generated: this
  // table IS the access model, and a reader must be able to check it by eye.
  const cases: Array<[Visibility, string, Viewer, boolean]> = [
    ["org", "owner", viewer(OWNER, "member", "owner@acme.com"), true],
    ["org", "admin", viewer(ADMIN, "admin", "admin@acme.com"), true],
    ["org", "member", viewer(MEMBER, "member", "member@acme.com"), true],
    ["org", "participant", viewer("usr_p", "member", "guest@other.com"), true],
    ["org", "anonymous", viewer(undefined, "member"), true],

    ["admins", "owner", viewer(OWNER, "member", "owner@acme.com"), true],
    ["admins", "admin", viewer(ADMIN, "admin", "admin@acme.com"), true],
    ["admins", "member", viewer(MEMBER, "member", "member@acme.com"), false],
    ["admins", "participant", viewer("usr_p", "member", "guest@other.com"), true],
    ["admins", "anonymous", viewer(undefined, "member"), false],

    ["private", "owner", viewer(OWNER, "member", "owner@acme.com"), true],
    ["private", "admin", viewer(ADMIN, "admin", "admin@acme.com"), false],
    ["private", "member", viewer(MEMBER, "member", "member@acme.com"), false],
    ["private", "participant", viewer("usr_p", "member", "guest@other.com"), true],
    ["private", "anonymous", viewer(undefined, "member"), false],
  ];

  for (const [level, who, v, expected] of cases) {
    it(`${level}: ${who} → ${expected ? "sees it" : "does not"}`, () => {
      expect(canView(item(level, ["guest@other.com"]), v)).toBe(expected);
    });
  }

  it("gives an admin NO override on private — the label must not be a lie", () => {
    // The single most load-bearing row above, asserted again on its own so a
    // future edit to the table cannot quietly flip it in passing.
    expect(canView(item("private"), viewer(ADMIN, "admin", "admin@acme.com"))).toBe(false);
  });

  it("keeps participants in at every level, including private", () => {
    // The ladder governs bystanders, never counterparties: hiding a document
    // from the person being asked to sign it is a broken product.
    for (const level of VISIBILITY_ORDER) {
      expect(canView(item(level, ["signer@other.com"]), viewer("usr_s", "member", "signer@other.com"))).toBe(true);
    }
  });

  it("matches participants case-insensitively and ignores surrounding space", () => {
    const doc = item("private", ["  Signer@Other.COM "]);
    expect(canView(doc, viewer("usr_s", "member", "signer@other.com"))).toBe(true);
    expect(isParticipant(doc, "SIGNER@OTHER.COM")).toBe(true);
    expect(isParticipant(doc, "")).toBe(false);
    expect(isParticipant(doc, null)).toBe(false);
  });

  it("never treats two nulls as the same person", () => {
    // A system-imported row has ownerId null and an internal caller has no id.
    // A bare equality check would make the caller the owner of every such row.
    const orphan: Shareable = { visibility: "private", ownerId: null, participantEmails: [] };
    expect(canView(orphan, { id: undefined, role: "member" })).toBe(false);
    expect(canView(orphan, { id: undefined, role: "admin" })).toBe(false);
  });

  it("honours a tighter legacy fallback when the caller passes one", () => {
    const legacy: Shareable = { visibility: null, ownerId: OWNER };
    expect(canView(legacy, viewer(MEMBER, "member"))).toBe(true);
    expect(canView(legacy, viewer(MEMBER, "member"), "private")).toBe(false);
  });
});

describe("visibleVisibilitiesFor", () => {
  it("never includes private, for anyone", () => {
    // Private rows reach a viewer through the ownership or participation arms
    // of a list query's OR — never through the level arm.
    expect(visibleVisibilitiesFor({ role: "member" })).not.toContain("private");
    expect(visibleVisibilitiesFor({ role: "admin" })).not.toContain("private");
  });

  it("gives admins the admins rung and members only org", () => {
    expect(visibleVisibilitiesFor({ role: "admin" })).toEqual(["org", "admins"]);
    expect(visibleVisibilitiesFor({ role: "member" })).toEqual(["org"]);
  });

  it("agrees with canView for a non-owner, non-participant at every level", () => {
    // The SQL-side shortcut and the row-side predicate must not drift: for a
    // pure bystander, "level is in the list" and "canView" are the same answer.
    for (const role of ["admin", "member"] as const) {
      const allowed = visibleVisibilitiesFor({ role });
      for (const level of VISIBILITY_ORDER) {
        const bystander = canView(
          { visibility: level, ownerId: OWNER, participantEmails: [] },
          { id: "usr_bystander", role, email: "by@acme.com" },
        );
        expect(allowed.includes(level), `${role} @ ${level}`).toBe(bystander);
      }
    }
  });
});

describe("membership invariants", () => {
  const admin: Member = { id: ADMIN, email: "a@acme.com", role: "admin", status: "active" };
  const admin2: Member = { id: "usr_a2", email: "a2@acme.com", role: "admin", status: "active" };
  const member: Member = { id: MEMBER, email: "m@acme.com", role: "member", status: "active" };
  const offAdmin: Member = { id: "usr_off", email: "off@acme.com", role: "admin", status: "deactivated" };
  const invitedAdmin: Member = { id: "usr_inv", email: "inv@acme.com", role: "admin", status: "invited" };

  it("counts only admins who can actually administer", () => {
    // A deactivated admin administers nothing, and an invited one has never
    // signed in — counting either would let an org demote its only working
    // admin on the strength of an unaccepted email.
    expect(activeAdmins([admin, offAdmin, invitedAdmin, member]).map((m) => m.id)).toEqual([ADMIN]);
    expect(isLastActiveAdmin([admin, offAdmin, invitedAdmin, member], ADMIN)).toBe(true);
  });

  it("refuses to demote the last admin", () => {
    expect(canChangeRole([admin, member], ADMIN, "member")).toEqual({
      allowed: false,
      reason: "last-admin",
    });
  });

  it("allows self-demotion once a second admin exists", () => {
    // Blocking an admin from handing in their own badge when a colleague can
    // cover is paternalism, not safety.
    expect(canChangeRole([admin, admin2], ADMIN, "member")).toEqual({ allowed: true });
  });

  it("promotes unconditionally", () => {
    expect(canChangeRole([admin, member], MEMBER, "admin")).toEqual({ allowed: true });
  });

  it("reports an unchanged role as a no-op rather than an allowed write", () => {
    // So a caller skips the write AND the audit event, instead of recording a
    // change that did not happen.
    expect(canChangeRole([admin, member], MEMBER, "member")).toEqual({
      allowed: false,
      reason: "no-op",
    });
  });

  it("refuses to deactivate the last admin — the same hole, the other door", () => {
    expect(canSetActive([admin, member], ADMIN, false)).toEqual({
      allowed: false,
      reason: "last-admin",
    });
    expect(canSetActive([admin, admin2], ADMIN, false)).toEqual({ allowed: true });
  });

  it("re-activates unconditionally", () => {
    expect(canSetActive([admin, offAdmin], "usr_off", true)).toEqual({ allowed: true });
  });

  it("reports an unknown user as not-found, never as allowed", () => {
    expect(canChangeRole([admin], "nope", "admin")).toEqual({ allowed: false, reason: "not-found" });
    expect(canSetActive([admin], "nope", false)).toEqual({ allowed: false, reason: "not-found" });
  });

  it("locks the row for the last admin so the reason is stated once", () => {
    expect(isRowLocked([admin, member], ADMIN)).toBe(true);
    expect(isRowLocked([admin, admin2], ADMIN)).toBe(false);
  });
});

describe("space rights", () => {
  it("orders least first, and recognises exactly the three", () => {
    expect(SPACE_RIGHTS).toEqual(["read", "edit", "manage"]);
    for (const r of SPACE_RIGHTS) expect(isSpaceRight(r)).toBe(true);
    for (const junk of ["", "Edit", "edit ", "view", "write", "admin", "owner", null, undefined, 2]) {
      expect(isSpaceRight(junk)).toBe(false);
    }
  });

  it("includes every right before it, and none after", () => {
    // Written out: this table is what each right means.
    const cases: Array<[SpaceRight, SpaceRight, boolean]> = [
      ["read", "read", true],
      ["read", "edit", false],
      ["read", "manage", false],
      ["edit", "read", true],
      ["edit", "edit", true],
      ["edit", "manage", false],
      ["manage", "read", true],
      ["manage", "edit", true],
      ["manage", "manage", true],
    ];
    for (const [held, needed, expected] of cases) {
      expect(spaceRightIncludes(held, needed), `${held} includes ${needed}`).toBe(expected);
    }
  });

  it("grants nothing, not even read, for a stored value that is not a right", () => {
    // A row written by hand or by an older build ("owner", "MANAGE") must fail
    // closed rather than be read as the nearest right.
    for (const junk of [null, undefined, "", "owner", "MANAGE", "admin"]) {
      expect(spaceRightIncludes(junk, "read")).toBe(false);
    }
  });
});

describe("spaceRightFor: the ladder meets a space's rows", () => {
  const admin: Viewer = viewer(ADMIN, "admin");
  const member: Viewer = viewer(MEMBER, "member");

  it("gives a member read from the ladder and nothing more, and an org admin manage wherever it reads", () => {
    const cases: Array<[Visibility, Viewer, SpaceRight | null]> = [
      ["org", member, "read"],
      ["org", admin, "manage"],
      ["admins", member, null],
      ["admins", admin, "manage"],
      ["private", member, null],
      ["private", admin, null],
    ];
    for (const [level, v, expected] of cases) {
      expect(spaceRightFor({ visibility: level, memberRight: null }, v), `${level} / ${v.role}`).toBe(expected);
    }
  });

  it("gives an org admin no way into a private space, with or without a lesser row elsewhere", () => {
    // The attack: an admin opening, or rewriting, a space its members made
    // private. `private` excludes admins everywhere in the suite.
    expect(spaceRightFor({ visibility: "private", memberRight: null }, admin)).toBeNull();
    // A row in a private space is the space's own word, and an admin holding one keeps exactly it.
    for (const right of SPACE_RIGHTS) expect(spaceRightFor({ visibility: "private", memberRight: right }, admin)).toBe(right);
  });

  it("raises an org admin's lesser row to manage on a rung it reads", () => {
    for (const right of SPACE_RIGHTS) {
      expect(spaceRightFor({ visibility: "org", memberRight: right }, admin)).toBe("manage");
      expect(spaceRightFor({ visibility: "admins", memberRight: right }, admin)).toBe("manage");
    }
  });

  it("takes the row's right at every level, a member's included", () => {
    for (const level of VISIBILITY_ORDER) {
      for (const right of SPACE_RIGHTS) {
        expect(spaceRightFor({ visibility: level, memberRight: right }, member)).toBe(right);
      }
    }
  });

  it("folds an unknown level to private: a space has no legacy era to keep open", () => {
    expect(spaceRightFor({ visibility: null, memberRight: null }, admin)).toBeNull();
    expect(spaceRightFor({ visibility: "public", memberRight: null }, member)).toBeNull();
  });

  it("reads a row that is not a right as no row", () => {
    expect(spaceRightFor({ visibility: "private", memberRight: "owner" }, member)).toBeNull();
    expect(spaceRightFor({ visibility: "org", memberRight: "owner" }, member)).toBe("read");
  });
});

describe("space membership invariants", () => {
  const person = (id: string, right: SpaceRight, status: SpaceMember["status"] = "active"): SpaceMember => ({
    id,
    right,
    status,
    agent: false,
  });
  const manager = person("usr_m1", "manage");
  const manager2 = person("usr_m2", "manage");
  const editor = person("usr_e", "edit");
  const offManager = person("usr_off", "manage", "deactivated");
  const invitedManager = person("usr_inv", "manage", "invited");
  const agentManager: SpaceMember = { id: "usr_bot", right: "manage", status: "active", agent: true };

  it("refuses the last active human manager stepping down or being removed", () => {
    expect(canSetSpaceRight([manager, editor], manager.id, "edit")).toEqual({
      allowed: false,
      reason: "last-human-manager",
    });
    expect(canSetSpaceRight([manager, editor], manager.id, null)).toEqual({
      allowed: false,
      reason: "last-human-manager",
    });
  });

  it("counts only people who can act: not deactivated, invited or agent managers", () => {
    // Each of these would let a space shed its only working person on the
    // strength of somebody, or something, that cannot answer for it.
    const members = [manager, offManager, invitedManager, agentManager, editor];
    expect(isLastHumanManager(members, manager.id)).toBe(true);
    expect(canSetSpaceRight(members, manager.id, "read")).toEqual({
      allowed: false,
      reason: "last-human-manager",
    });
  });

  it("does not count a deactivated human manager, so the space has no person governing it", () => {
    expect(hasHumanManager([offManager, agentManager])).toBe(false);
    expect(hasHumanManager([offManager, manager])).toBe(true);
  });

  it("allows stepping down once a second person manages", () => {
    expect(canSetSpaceRight([manager, manager2], manager.id, "edit")).toEqual({ allowed: true });
    expect(canSetSpaceRight([manager, manager2], manager.id, null)).toEqual({ allowed: true });
  });

  it("lets an agent hold any right, manage included, and step down freely", () => {
    expect(canSetSpaceRight([manager], "usr_bot", "manage")).toEqual({ allowed: true });
    expect(canSetSpaceRight([manager, agentManager], agentManager.id, "edit")).toEqual({ allowed: true });
    expect(canSetSpaceRight([manager, agentManager], agentManager.id, null)).toEqual({ allowed: true });
  });

  it("takes a space an agent creates only with its owner managing beside it", () => {
    // The attack: a space governed by agents alone, where a model that reads
    // untrusted text decides who reads it and whether AI writes land unreviewed.
    const owner = person("usr_owner", "manage");
    expect(hasHumanManager([agentManager])).toBe(false);
    expect(hasHumanManager([agentManager, owner])).toBe(true);
    // An owner who has been deactivated answers for nothing.
    expect(hasHumanManager([agentManager, { ...owner, status: "deactivated" }])).toBe(false);
  });

  it("refuses the owner leaving while only the agent would be left managing", () => {
    const owner = person("usr_owner", "manage");
    for (const next of ["edit", "read", null] as const) {
      expect(canSetSpaceRight([agentManager, owner], owner.id, next)).toEqual({
        allowed: false,
        reason: "last-human-manager",
      });
    }
  });

  it("takes a person's new space with them as its one manager", () => {
    expect(hasHumanManager([person("usr_new", "manage")])).toBe(true);
    expect(canSetSpaceRight([], "usr_new", "manage")).toEqual({ allowed: true });
  });

  it("gives, raises and removes other rights freely", () => {
    expect(canSetSpaceRight([manager, editor], editor.id, "manage")).toEqual({ allowed: true });
    expect(canSetSpaceRight([manager, editor], editor.id, null)).toEqual({ allowed: true });
  });

  it("reports an unchanged right as a no-op rather than an allowed write", () => {
    expect(canSetSpaceRight([manager, editor], editor.id, "edit")).toEqual({ allowed: false, reason: "no-op" });
    expect(canSetSpaceRight([manager], "usr_none", null)).toEqual({ allowed: false, reason: "no-op" });
  });
});

describe("memberStatus", () => {
  it("maps each product's own column onto one value", () => {
    expect(memberStatus({ deactivatedAt: new Date() })).toBe("deactivated"); // Corsac
    expect(memberStatus({ disabledAt: new Date() })).toBe("deactivated"); // Fennec
    expect(memberStatus({ invitePendingAt: new Date() })).toBe("invited");
    expect(memberStatus({})).toBe("active");
  });

  it("lets deactivation beat a pending invite", () => {
    // An invite revoked by switching the account off is not still pending.
    expect(memberStatus({ deactivatedAt: new Date(), invitePendingAt: new Date() })).toBe("deactivated");
  });

  it("treats a product with no invite flow as never reporting invited", () => {
    expect(memberStatus({ invitePendingAt: null })).toBe("active");
  });
});

describe("copy", () => {
  it("has copy for every visibility, role and status — no unlabelled value", () => {
    // An enum value with no entry renders as `undefined` in a picker, which is
    // exactly the drift this table exists to prevent. Every field, not just
    // `label`: a missing `chip` is an empty badge in a table row, which reads
    // as "no sharing level" rather than as a bug.
    for (const v of VISIBILITY_ORDER) {
      expect(VISIBILITY_COPY[v]?.label).toBeTruthy();
      expect(VISIBILITY_COPY[v]?.chip).toBeTruthy();
      expect(VISIBILITY_COPY[v]?.blurb).toBeTruthy();
      expect(VISIBILITY_COPY[v]?.audience).toBeTruthy();
    }
    for (const r of ROLES) {
      expect(ROLE_COPY[r]?.label).toBeTruthy();
      expect(ROLE_COPY[r]?.chip).toBeTruthy();
    }
    for (const s of MEMBER_STATUSES) {
      expect(STATUS_COPY[s]?.label).toBeTruthy();
      expect(STATUS_COPY[s]?.chip).toBeTruthy();
    }
    for (const r of SPACE_RIGHTS) {
      expect(SPACE_RIGHT_COPY[r]?.label).toBeTruthy();
      expect(SPACE_RIGHT_COPY[r]?.chip).toBeTruthy();
      expect(SPACE_RIGHT_COPY[r]?.blurb).toBeTruthy();
      expect(SPACE_RIGHT_COPY[r]?.audience).toBeTruthy();
    }
  });

  it("keeps every chip short enough for a table badge", () => {
    // The reason `chip` exists is that `label` does not fit. A "short" form
    // that grew back to sentence length would quietly reintroduce the problem.
    for (const v of VISIBILITY_ORDER) expect(VISIBILITY_COPY[v].chip.length).toBeLessThanOrEqual(10);
    for (const r of ROLES) expect(ROLE_COPY[r].chip.length).toBeLessThanOrEqual(10);
    for (const s of MEMBER_STATUSES) expect(STATUS_COPY[s].chip.length).toBeLessThanOrEqual(10);
    for (const r of SPACE_RIGHTS) expect(SPACE_RIGHT_COPY[r].chip.length).toBeLessThanOrEqual(10);
  });

  it("defines no copy for a value that is not in the union", () => {
    // The other direction: a level deleted from the union must not leave a
    // stale label behind that a product could still be rendering.
    expect(Object.keys(VISIBILITY_COPY).sort()).toEqual([...VISIBILITY_ORDER].sort());
    expect(Object.keys(ROLE_COPY).sort()).toEqual([...ROLES].sort());
    expect(Object.keys(STATUS_COPY).sort()).toEqual([...MEMBER_STATUSES].sort());
    expect(Object.keys(SPACE_RIGHT_COPY).sort()).toEqual([...SPACE_RIGHTS].sort());
  });

  it("says out loud that private excludes the people who manage the product, and the Owner", () => {
    // The most surprising fact in the model, and the one an owner most needs to
    // be sure of. If the code keeps the promise but the copy stops saying it,
    // the feature is unusable for the reason it exists.
    const said = VISIBILITY_COPY.private.audience.toLowerCase();
    expect(said).toContain("not to managers");
    expect(said).toContain("not to the owner");
  });

  it("never says admin inside a product: the levels are can use and can manage", () => {
    // Product owner: one admin, the Owner, in Codefox Admin. The stored words stay `admin` and
    // `admins`; what a person reads is "can manage" and "managers".
    expect(ROLE_COPY.admin.label).toBe("Can manage");
    expect(ROLE_COPY.member.label).toBe("Can use");
    expect(VISIBILITY_COPY.admins.label).toBe("Share with managers only");
    const words = (copy: unknown): string[] =>
      typeof copy === "string" ? [copy] : copy && typeof copy === "object" ? Object.values(copy).flatMap(words) : [];
    for (const said of [VISIBILITY_COPY, ROLE_COPY, MEMBERSHIP_COPY].flatMap(words)) {
      expect(said, said).not.toMatch(/\badmins?\b/i);
    }
  });

  it("phrases the last-admin refusal as the way out, not as a denial", () => {
    expect(MEMBERSHIP_COPY.lastAdmin).toMatch(/give someone else that level first/i);
    expect(SPACE_MEMBERSHIP_COPY.lastHumanManager).toMatch(/make someone else a manager/i);
  });

  it("every string is non-empty", () => {
    const flat = [
      ...Object.values(MEMBERSHIP_COPY),
      ...Object.values(ORGANIZATION_COPY),
      ...Object.values(SPACE_MEMBERSHIP_COPY),
    ];
    for (const s of flat) expect(String(s).trim().length).toBeGreaterThan(0);
  });
});

describe("roles", () => {
  it("recognises exactly admin and member", () => {
    expect(ROLES).toEqual(["admin", "member"]);
    expect(isRole("admin")).toBe(true);
    expect(isRole("owner")).toBe(false); // Fennec's legacy label is not a role here
    expect(isRole(null)).toBe(false);
  });
});

describe("settings information architecture", () => {
  it("has stable, unique slugs in one canonical order", () => {
    // Products route on these. A renamed slug is a dead settings URL in three
    // apps at once.
    expect(ACCESS_SETTINGS_IA.map((s) => s.slug)).toEqual(["people", "organization", "sharing"]);
    expect(new Set(ACCESS_SETTINGS_IA.map((s) => s.slug)).size).toBe(ACCESS_SETTINGS_IA.length);
  });

  it("gives every section a blurb — a nav that only says People makes you click", () => {
    for (const s of ACCESS_SETTINGS_IA) expect(s.blurb.trim()).not.toBe("");
  });

  it("has the same three parts in every product, in one order: You, Workspace, Server", () => {
    expect(SETTINGS_GROUPS.map((group) => group.id)).toEqual(["you", "workspace", "server"]);
    expect(SETTINGS_GROUPS.map((group) => group.label)).toEqual(["You", "Workspace", "Server"]);
    expect(settingsGroupLabel("server")).toBe("Server");
  });

  it("calls the shared pages by one name, and the access sections agree with it", () => {
    const label = (slug: string) => ACCESS_SETTINGS_IA.find((s) => s.slug === slug)!.label;
    expect(label("people")).toBe(SETTINGS_PAGE_NAMES.people);
    expect(label("organization")).toBe(SETTINGS_PAGE_NAMES.company);
    expect(label("sharing")).toBe(SETTINGS_PAGE_NAMES.sharing);
    // "admin" is not a word a person reads inside a product (see the levels above).
    for (const name of Object.values(SETTINGS_PAGE_NAMES)) expect(name).not.toMatch(/admin/i);
  });
});

describe("centralDirectory", () => {
  it("is off until the product itself is on central sign-in; an apex alone enables nothing", () => {
    expect(centralDirectory({})).toBeNull();
    expect(centralDirectory({ CODEFOX_APEX: "example.com" })).toBeNull();
    expect(centralDirectory({ CODEFOX_AUTH_ORIGIN: "https://admin.example.com" })).toBeNull();
    expect(centralDirectory({ CODEFOX_AUTH_ISSUER: "  ", CODEFOX_APEX: "example.com" })).toBeNull();
  });

  it("links to Admin's People page through originFor", () => {
    expect(
      centralDirectory({ CODEFOX_AUTH_ISSUER: "https://admin.example.com", CODEFOX_APEX: "example.com" }),
    ).toEqual({ adminUrl: "https://admin.example.com/people" });
    expect(
      centralDirectory({
        CODEFOX_AUTH_ISSUER: "https://auth.example.com",
        CODEFOX_AUTH_ORIGIN: "https://auth.example.com/",
      }),
    ).toEqual({ adminUrl: "https://auth.example.com/people" });
  });

  it("stays off when Admin's origin does not resolve", () => {
    expect(centralDirectory({ CODEFOX_AUTH_ISSUER: "https://admin.example.com" })).toBeNull();
  });
});

// Dependency boundary — the runtime graph, not a grep
//
// `/access` is imported by a Next.js server component in three apps, by an
// Edge-capable middleware, and by a SQLite query builder. The same constraint
// `/tenancy` and `/apps` carry applies here, and for the same reason: one zod
// or next-auth edge and the module stops being importable from half of them.
// This mirrors the walk in grants.test.ts rather than grepping the directory,
// so a hop through `../tenancy` or `../contracts` is caught wherever it lands.

const SRC = new URL("../src/", import.meta.url);

const decomment = (s: string): string =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

function valueImportsOf(relPath: string): string[] {
  const source = decomment(readFileSync(new URL(relPath, SRC), "utf8"));
  const out: string[] = [];
  const withFrom = /\b(import|export)((?:(?!\bfrom\b)[\s\S])*?)\bfrom\s*["']([^"']+)["']/g;
  for (const m of source.matchAll(withFrom)) {
    const body = m[2] ?? "";
    if (/^\s+type\b/.test(body)) continue;
    out.push(m[3] as string);
  }
  for (const m of source.matchAll(/\bimport\s*["']([^"']+)["']/g)) out.push(m[1] as string);
  return out;
}

function resolveRel(fromRel: string, spec: string): string {
  return new URL(spec, new URL(fromRel, SRC)).href.slice(SRC.href.length);
}

const FORBIDDEN = (spec: string): boolean =>
  spec === "zod" ||
  spec === "server-only" ||
  spec === "next" ||
  spec === "next-auth" ||
  spec === "react" ||
  spec.startsWith("node:") ||
  spec.startsWith("next/") ||
  spec.startsWith("next-auth/") ||
  spec.startsWith("react/") ||
  spec.startsWith("@auth/");

describe("package boundaries", () => {
  it("nothing reachable from access/index imports zod, next, react, node:* or server-only", () => {
    const seen = new Set<string>();
    const offenders: string[] = [];
    const queue = ["access/index.ts"];

    while (queue.length > 0) {
      const file = queue.shift() as string;
      if (seen.has(file)) continue;
      seen.add(file);
      for (const spec of valueImportsOf(file)) {
        if (spec.startsWith(".")) queue.push(resolveRel(file, spec));
        else if (FORBIDDEN(spec)) offenders.push(`${file} -> ${spec}`);
      }
    }

    expect(offenders).toEqual([]);
    // The walk must actually have walked — a parser matching nothing would pass
    // while proving nothing. `tenancy/domains.ts` is absent on purpose: every
    // edge to it from this module is `import type`, so it is erased before
    // anything runs. If one ever becomes a value import, this list changes and
    // the assertion fails loudly rather than silently widening the graph.
    // `apps/registry.ts` is the one value edge out: `centralDirectory` derives
    // Admin's origin with `originFor`, and the registry is dependency-free too.
    expect([...seen].sort()).toEqual([
      "access/copy.ts",
      "access/directory.ts",
      "access/ia.ts",
      "access/index.ts",
      "access/membership.ts",
      "access/people-master.ts",
      "access/sharing.ts",
      "access/spaces.ts",
      "access/visibility.ts",
      "apps/registry.ts",
    ]);
  });

  it("takes only type-only edges to tenancy", () => {
    // Asserted directly as well as through the walk: `OrgRole` is the one thing
    // /access borrows, and borrowing it as a value would drag tenancy's graph
    // in behind it.
    for (const f of ["access/visibility.ts", "access/membership.ts"]) {
      const source = readFileSync(new URL(f, SRC), "utf8");
      expect(source, f).toContain('import type { OrgRole } from "../tenancy/domains.ts"');
      expect(valueImportsOf(f).filter((s) => s.includes("tenancy")), f).toEqual([]);
    }
  });
});
