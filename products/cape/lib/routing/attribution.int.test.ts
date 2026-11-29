import { beforeEach, describe, expect, it } from "vitest";

import { db } from "@/lib/db/client";
import { clients, numbers, tenants } from "@/lib/db/schema/scope";
import { newId } from "@/lib/ids";
import { resetDb } from "@/lib/test/db";
import { attributeInboundNumber, isE164 } from "./attribution";

const MAPPED = "+27100000001";

async function seed() {
  const tenantId = newId("tnt");
  const clientId = newId("cli");
  const numberId = newId("num");
  await db.insert(tenants).values({ id: tenantId, name: "Codefox" });
  await db.insert(clients).values({ id: clientId, tenantId, name: "Acme" });
  await db.insert(numbers).values({
    id: numberId,
    e164: MAPPED,
    tenantId,
    clientId,
    label: "Acme support",
    greeting: "Welcome to Acme",
  });
  return { tenantId, clientId, numberId };
}

describe("isE164", () => {
  it("accepts a well-formed number", () => {
    expect(isE164("+27821234567")).toBe(true);
    expect(isE164("+14155550123")).toBe(true);
  });

  it("rejects anything else", () => {
    for (const bad of ["", "27821234567", "+0821234567", "+27", "+2782123456789012", "+27-82-123", "tel:+2782", "+27 82 123 4567"]) {
      expect(isE164(bad), bad).toBe(false);
    }
  });
});

describe("inbound number attribution", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("attributes a mapped number to its client", async () => {
    const { tenantId, clientId, numberId } = await seed();
    const out = await attributeInboundNumber(MAPPED);
    expect(out).toEqual({
      state: "attributed",
      numberId,
      tenantId,
      clientId,
      label: "Acme support",
      greeting: "Welcome to Acme",
    });
  });

  it("tolerates surrounding whitespace in the delivered value", async () => {
    await seed();
    expect((await attributeInboundNumber(`  ${MAPPED} `)).state).toBe("attributed");
  });

  // OBS-2: an adapter may not guess. An unmapped number reaches no tenant.
  // The failure this rule exists to prevent: on a single-tenant install (as here) it is
  // tempting to fall back to "the only tenant". That is a guess, and it puts an
  // unrecognised caller into a real client's state.
  it("leaves an unmapped number unattributed, never falling back to the only tenant", async () => {
    await seed();
    const out = await attributeInboundNumber("+27100000999");
    expect(out).toEqual({
      state: "unattributed",
      reason: "unknown_number",
    });
    expect(JSON.stringify(out)).not.toContain("tnt_");
  });

  it("distinguishes a malformed destination from an unmapped one", async () => {
    await seed();
    expect(await attributeInboundNumber("not-a-number")).toEqual({
      state: "unattributed",
      reason: "malformed_number",
    });
    expect(await attributeInboundNumber(null)).toEqual({
      state: "unattributed",
      reason: "malformed_number",
    });
    expect(await attributeInboundNumber(undefined)).toEqual({
      state: "unattributed",
      reason: "malformed_number",
    });
  });

  // No normalisation beyond trimming: a number that needs rewriting to be
  // found is provisioned wrong, and rewriting is how a call reaches the wrong
  // client.
  it("does not match a number that differs by formatting", async () => {
    await seed();
    for (const variant of ["0027100000001", "27100000001", "+27 10 000 0001", "+27-10-000-0001"]) {
      expect((await attributeInboundNumber(variant)).state, variant).toBe("unattributed");
    }
  });

  it("keeps two clients' numbers apart", async () => {
    const first = await seed();
    const otherClient = newId("cli");
    await db.insert(clients).values({ id: otherClient, tenantId: first.tenantId, name: "Other" });
    await db.insert(numbers).values({
      id: newId("num"),
      e164: "+27100000002",
      tenantId: first.tenantId,
      clientId: otherClient,
      label: "Other support",
    });

    const a = await attributeInboundNumber(MAPPED);
    const b = await attributeInboundNumber("+27100000002");
    expect(a.state).toBe("attributed");
    expect(b.state).toBe("attributed");
    if (a.state === "attributed" && b.state === "attributed") {
      expect(a.clientId).not.toBe(b.clientId);
    }
  });
});
