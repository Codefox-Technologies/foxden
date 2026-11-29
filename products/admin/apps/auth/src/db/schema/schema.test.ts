import { describe, expect, it } from "vitest";
import { APP_IDS, REVOCATION_REASONS } from "@codefox/shared/contracts/events.ts";
import { accessEventKind, appId, identityKind, revocationReason } from "./enums";
import { accessEvents, appGrants } from "./access";
import { appIdentities, identities, invitations, orgs, ssoLinks } from "./identity";
import { signingKeys } from "./keys";

/**
 * This file is also the proof that a **value** import from `@codefox/shared`
 * resolves under vitest — `APP_IDS` and `REVOCATION_REASONS` are runtime arrays,
 * not types, and the assertions below read them. The same import is what the
 * Next build compiles (see `enums.ts`), so app build and test agree.
 *
 * Why it matters that these are the *same* arrays and not copies: the products
 * already speak this contract. A reason this service can write but a consumer's
 * `revocationReasonSchema` rejects is a revocation that silently fails to
 * propagate, which is the one failure the whole mechanism exists to prevent.
 */
describe("database enums track the shared contract", () => {
  it("app_id is exactly APP_IDS (never 'crm' — the app id is 'fennec')", () => {
    expect(appId.enumValues).toEqual(APP_IDS);
    expect(appId.enumValues).toContain("pulse");
    expect(appId.enumValues).not.toContain("crm");
  });

  it("revocation_reason is exactly REVOCATION_REASONS", () => {
    expect(revocationReason.enumValues).toEqual(REVOCATION_REASONS);
  });

  it("the shared arrays are real runtime values, not erased types", () => {
    // `import type` would compile and then vanish, and the enum above would be
    // built from `undefined`. Asserting on length pins that they survive.
    expect(APP_IDS.length).toBeGreaterThan(0);
    expect(REVOCATION_REASONS.length).toBeGreaterThan(0);
  });
});

describe("schema invariants visible without a database", () => {
  it("an identity belongs to exactly one org (org_id is NOT NULL, no join table)", () => {
    expect(identities.orgId.notNull).toBe(true);
  });

  it("an identity is a person unless it was made an agent (identity_kind, 0025)", () => {
    expect(identities.kind.notNull).toBe(true);
    expect(identities.kind.default).toBe("person");
    expect(identityKind.enumValues).toEqual(["person", "agent"]);
    expect(identities.ownerIdentityId.notNull).toBe(false);
  });

  it("orgs.domain is nullable — a client org may have no domain", () => {
    expect(orgs.domain.notNull).toBe(false);
  });

  it("auto_provision defaults to false — a mapped domain is not a membership list", () => {
    expect(orgs.autoProvision.default).toBe(false);
  });

  it("a grant's role is free text per app, never a cross-app enum", () => {
    // The moment this becomes a pgEnum, some later task will be tempted to
    // collapse fennec's 'admin' and recall's 'admin' into one value because they
    // are spelled alike. They are different powers. It stays text on purpose.
    expect(appGrants.role.enumValues).toBeUndefined();
    expect(appGrants.role.notNull).toBe(true);
  });

  it("revocation is a timestamp, not a DELETE — history survives", () => {
    expect(appGrants.revokedAt.notNull).toBe(false);
    expect(accessEvents.kind.enumValues).toEqual(accessEventKind.enumValues);
  });

  it("access_events carries the app's own user id, not just the identity", () => {
    // This is what lets a consumer find its own row without ever having heard
    // of an `idn_*` id.
    expect(accessEvents.externalUserId.notNull).toBe(true);
  });

  it("signing keys separate kid from key_version", () => {
    expect(signingKeys.kid.notNull).toBe(true);
    expect(signingKeys.keyVersion.notNull).toBe(true);
    expect(signingKeys.kid.name).not.toBe(signingKeys.keyVersion.name);
  });

  it("invitations are scoped to an org and expire", () => {
    expect(invitations.orgId.notNull).toBe(true);
    expect(invitations.expiresAt.notNull).toBe(true);
    expect(invitations.tokenHash.isUnique).toBe(true);
  });

  it("sso links and app identities exist as their own tables", () => {
    expect(ssoLinks.subject.notNull).toBe(true);
    expect(appIdentities.externalUserId.notNull).toBe(true);
  });
});
