import { describe, expect, it } from "vitest";
import {
  MEMBER_INVITATION_PATH,
  memberInvitationResultSchema,
  memberInvitationSchema,
  signMemberInvitation,
  verifyMemberInvitation,
  type MemberInvitation,
} from "../src/contracts/provision.ts";
import { SIGNATURE_HEADER, signBody, signedBodyPayload, signedGatewayPayload } from "../src/contracts/hmac.ts";
import { TIMESTAMP_HEADER } from "../src/contracts/feed-client.ts";

const SECRET = "s".repeat(40);
const NOW = 1_790_000_000;

const invitation: MemberInvitation = {
  v: 1,
  app: "fennec",
  identityId: "idn_ada",
  email: "ada@example.com",
  name: "Ada Lovelace",
  role: "member",
  kind: "person",
};

function headersOf(record: Record<string, string>) {
  const map = new Map(Object.entries(record).map(([k, v]) => [k.toLowerCase(), v]));
  return { get: (name: string) => map.get(name.toLowerCase()) ?? null };
}

function verify(signed: { body: string; headers: Record<string, string> }, overrides: Partial<{ app: "fennec" | "corsac"; nowSec: number; secret: string }> = {}) {
  return verifyMemberInvitation({
    raw: signed.body,
    headers: headersOf(signed.headers),
    secret: overrides.secret ?? SECRET,
    app: overrides.app ?? "fennec",
    nowSec: overrides.nowSec ?? NOW,
  });
}

describe("member invitation", () => {
  it("round-trips a signed invitation", () => {
    const result = verify(signMemberInvitation(invitation, SECRET, NOW));
    expect(result).toEqual({ ok: true, invitation });
  });

  it("normalises a mixed-case, padded email so one person is one row", () => {
    const signed = signMemberInvitation({ ...invitation, email: "  Ada@Example.COM " }, SECRET, NOW);
    expect(JSON.parse(signed.body).email).toBe("ada@example.com");
    const result = verify(signed);
    expect(result.ok && result.invitation.email).toBe("ada@example.com");
    // The receiving side normalises too, whatever the sender did.
    expect(memberInvitationSchema.parse({ ...invitation, email: "ADA@EXAMPLE.COM" }).email).toBe("ada@example.com");
  });

  it("reads an invitation without kind (an older Admin) as a person, and carries an agent through", () => {
    const { kind: _omitted, ...older } = invitation;
    const fromOlder = verify(signMemberInvitation(older, SECRET, NOW));
    expect(fromOlder.ok && fromOlder.invitation.kind).toBe("person");
    // A receiver reading a body an older Admin serialised itself gets a person too.
    expect(memberInvitationSchema.parse(older).kind).toBe("person");

    const agent = verify(signMemberInvitation({ ...invitation, kind: "agent" }, SECRET, NOW));
    expect(agent.ok && agent.invitation.kind).toBe("agent");
    expect(memberInvitationSchema.safeParse({ ...invitation, kind: "robot" }).success).toBe(false);
  });

  it("carries an agent's owner as the receiving product's user id, and only for an agent", () => {
    const agent = { ...invitation, kind: "agent" as const, ownerAppUserId: "usr_owner" };
    const result = verify(signMemberInvitation(agent, SECRET, NOW));
    expect(result.ok && result.invitation.ownerAppUserId).toBe("usr_owner");
    // An Admin that sends none (older, or the owner not linked there) is still a valid invitation.
    expect(memberInvitationSchema.parse({ ...invitation, kind: "agent" }).ownerAppUserId).toBeUndefined();
    // A person has no owner, and the field is an id, never an address.
    expect(memberInvitationSchema.safeParse({ ...invitation, ownerAppUserId: "usr_owner" }).success).toBe(false);
    expect(memberInvitationSchema.safeParse({ ...agent, ownerAppUserId: "owner@example.com" }).success).toBe(false);
  });

  it("attack: an agent's owner cannot be swapped after signing", () => {
    const signed = signMemberInvitation({ ...invitation, kind: "agent", ownerAppUserId: "usr_owner" }, SECRET, NOW);
    const swapped = signed.body.replace('"usr_owner"', '"usr_someone"');
    expect(swapped).not.toBe(signed.body);
    expect(verify({ ...signed, body: swapped })).toEqual({ ok: false, error: "bad_signature" });
  });

  it("attack: a person's invitation cannot be re-labelled an agent after signing", () => {
    const signed = signMemberInvitation(invitation, SECRET, NOW);
    const relabelled = signed.body.replace('"kind":"person"', '"kind":"agent"');
    expect(relabelled).not.toBe(signed.body);
    expect(verify({ ...signed, body: relabelled })).toEqual({ ok: false, error: "bad_signature" });
  });

  it("refuses an email-shaped identityId (an id field must never carry an address)", () => {
    expect(memberInvitationSchema.safeParse({ ...invitation, identityId: "ada@example.com" }).success).toBe(false);
    expect(() => signMemberInvitation({ ...invitation, identityId: "ada@example.com" }, SECRET, NOW)).toThrow();
  });

  it("refuses a role outside the target app's vocabulary", () => {
    expect(memberInvitationSchema.safeParse({ ...invitation, role: "owner" }).success).toBe(false);
    expect(memberInvitationSchema.safeParse({ ...invitation, app: "management", role: "owner" }).success).toBe(true);
  });

  it("carries Fennec's manager through verbatim, and only to Fennec", () => {
    const result = verify(signMemberInvitation({ ...invitation, role: "manager" }, SECRET, NOW));
    expect(result.ok && result.invitation.role).toBe("manager");
    expect(memberInvitationSchema.safeParse({ ...invitation, app: "corsac", role: "manager" }).success).toBe(false);
  });

  it("attack: a tampered body fails the signature", () => {
    const signed = signMemberInvitation(invitation, SECRET, NOW);
    const tampered = signed.body.replace('"member"', '"admin"');
    expect(tampered).not.toBe(signed.body);
    expect(verify({ ...signed, body: tampered })).toEqual({ ok: false, error: "bad_signature" });
  });

  it("attack: a replay outside the skew window is stale", () => {
    const signed = signMemberInvitation(invitation, SECRET, NOW);
    expect(verify(signed, { nowSec: NOW + 299 }).ok).toBe(true);
    expect(verify(signed, { nowSec: NOW + 301 })).toEqual({ ok: false, error: "stale_request" });
    expect(verify(signed, { nowSec: NOW - 301 })).toEqual({ ok: false, error: "stale_request" });
  });

  it("attack: a re-serialised body does not carry the signature", () => {
    const signed = signMemberInvitation(invitation, SECRET, NOW);
    const reserialised = JSON.stringify(JSON.parse(signed.body), null, 2);
    expect(verify({ ...signed, body: reserialised })).toEqual({ ok: false, error: "bad_signature" });
  });

  it("attack: an invitation signed for one app is refused by another", () => {
    const signed = signMemberInvitation(invitation, SECRET, NOW);
    // Same secret on both sides (an explicit secret copied twice): the app in the
    // signed payload is still the receiver's, so it fails before the body is read.
    expect(verify(signed, { app: "corsac" })).toEqual({ ok: false, error: "bad_signature" });

    // A body re-addressed under a signature for the receiver is refused by name.
    const body = JSON.stringify({ ...invitation, app: "corsac" });
    const timestamp = String(NOW);
    const readdressed = {
      body,
      headers: {
        [TIMESTAMP_HEADER]: timestamp,
        [SIGNATURE_HEADER]: signBody(signedGatewayPayload(timestamp, "fennec", MEMBER_INVITATION_PATH, body), SECRET),
      },
    };
    expect(verify(readdressed)).toEqual({ ok: false, error: "wrong_app" });
  });

  it("attack: a signature over the bare body payload (another route's scheme) does not verify", () => {
    const body = JSON.stringify(invitation);
    const timestamp = String(NOW);
    const crossRoute = {
      body,
      headers: { [TIMESTAMP_HEADER]: timestamp, [SIGNATURE_HEADER]: signBody(signedBodyPayload(timestamp, body), SECRET) },
    };
    expect(verify(crossRoute)).toEqual({ ok: false, error: "bad_signature" });
  });

  it("refuses a wrong secret, a missing or malformed timestamp, and a signed non-invitation", () => {
    const signed = signMemberInvitation(invitation, SECRET, NOW);
    expect(verify(signed, { secret: "t".repeat(40) })).toEqual({ ok: false, error: "bad_signature" });
    expect(verify({ ...signed, headers: { ...signed.headers, [TIMESTAMP_HEADER]: "" } })).toEqual({ ok: false, error: "bad_timestamp" });
    expect(verify({ ...signed, headers: { ...signed.headers, [TIMESTAMP_HEADER]: "12.5" } })).toEqual({ ok: false, error: "bad_timestamp" });

    const timestamp = String(NOW);
    for (const body of ["not json", JSON.stringify({ ...invitation, v: 2 })]) {
      const signedJunk = {
        body,
        headers: {
          [TIMESTAMP_HEADER]: timestamp,
          [SIGNATURE_HEADER]: signBody(signedGatewayPayload(timestamp, "fennec", MEMBER_INVITATION_PATH, body), SECRET),
        },
      };
      expect(verify(signedJunk)).toEqual({ ok: false, error: "bad_body" });
    }
  });

  it("the result schema admits the four answers and nothing prose-shaped", () => {
    expect(memberInvitationResultSchema.parse({ status: "invited", externalUserId: "usr_1" })).toEqual({ status: "invited", externalUserId: "usr_1" });
    expect(memberInvitationResultSchema.parse({ status: "exists", externalUserId: "42", deactivated: true }).deactivated).toBe(true);
    expect(memberInvitationResultSchema.parse({ status: "created", externalUserId: "usr_fox" })).toEqual({ status: "created", externalUserId: "usr_fox" });
    expect(memberInvitationResultSchema.parse({ status: "conflict", externalUserId: null })).toEqual({ status: "conflict", externalUserId: null });
    expect(memberInvitationResultSchema.safeParse({ status: "conflict", externalUserId: "usr_human" }).success).toBe(false);
    expect(memberInvitationResultSchema.safeParse({ status: "welcome", externalUserId: null }).success).toBe(false);
    expect(memberInvitationResultSchema.safeParse({ status: "invited", externalUserId: "ada@example.com" }).success).toBe(false);
  });
});
