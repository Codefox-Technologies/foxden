import { describe, expect, it } from "vitest";
import { canView, VISIBILITY_ORDER, visibleVisibilitiesFor } from "@codefox/shared/access";
import { canRemoveDocument, CORSAC_FALLBACK, visibilityOf } from "./visibility";

describe("canRemoveDocument", () => {
  const doc = { ownerId: "usr_owner" };
  it("lets the owner and a manager void or delete, and no other member", () => {
    expect(canRemoveDocument({ id: "usr_owner", role: "member" }, doc)).toBe(true);
    expect(canRemoveDocument({ id: "usr_manager", role: "admin" }, doc)).toBe(true);
    expect(canRemoveDocument({ id: "usr_other", role: "member" }, doc)).toBe(false);
    // An ownerless row is nobody's to remove but a manager's.
    expect(canRemoveDocument({ id: "usr_other", role: "member" }, { ownerId: null })).toBe(false);
  });
});

/**
 * The pure half of Corsac's sharing ladder. The SQL half is in
 * `visibility.int.test.ts`, which needs a database.
 */

describe("visibilityOf", () => {
  it("reads each stored level as itself", () => {
    for (const level of VISIBILITY_ORDER) {
      expect(visibilityOf({ visibility: level })).toBe(level);
    }
  });

  it("folds an unrecognised value to private, not to org", () => {
    // Corsac's column is NOT NULL with a default and a CHECK constraint, so —
    // unlike Arctic, whose pre-column rows hold a genuine NULL that has always
    // read as org-visible — there is no history whose reading must be
    // preserved. With nothing to protect, an unreadable value exposes nothing.
    expect(CORSAC_FALLBACK).toBe("private");
    expect(visibilityOf({ visibility: null })).toBe("private");
    expect(visibilityOf({ visibility: undefined })).toBe("private");
    expect(visibilityOf({ visibility: "public" })).toBe("private");
  });
});

describe("the list clause agrees with the row predicate", () => {
  it("matches canView for a viewer who neither owns nor is named on the row", () => {
    // `visibleToViewer` builds SQL from `visibleVisibilitiesFor`; the row gate
    // (`canAccessDocument`) calls `canView`. Nothing in Corsac forces those two
    // to stay in step except this assertion and the shared package's own — so
    // it is made here too, in the product that would be wrong.
    for (const role of ["admin", "member"] as const) {
      const levels = visibleVisibilitiesFor({ role });
      for (const level of VISIBILITY_ORDER) {
        const throughCanView = canView(
          { visibility: level, ownerId: "usr_owner", participantEmails: [] },
          { id: "usr_other", role, email: "other@acme.test" },
          CORSAC_FALLBACK,
        );
        expect(levels.includes(level), `${role} @ ${level}`).toBe(throughCanView);
      }
    }
  });

  it("never puts private in the level arm, for any role", () => {
    // An owner reaches their private documents through the ownership arm of the
    // OR. If `private` ever appeared in the level list, every member would see
    // every private document in the org.
    expect(visibleVisibilitiesFor({ role: "member" })).not.toContain("private");
    expect(visibleVisibilitiesFor({ role: "admin" })).not.toContain("private");
  });
});
