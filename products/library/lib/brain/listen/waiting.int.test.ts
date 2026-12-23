/** Calls kept until the brain has an agent to act as are asked about again, however many wait and however the agent comes back. */
import { and, eq, isNotNull } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { brainCalls, brainOrgSettings, jobOutbox, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { seedOrg, seedPerson, type Org } from "@/lib/test/shell-factories";
import { setOrgBrain } from "../settings";
import { fileCall } from "./file";
import { LISTEN_JOB } from "./receive";
import { askWaitingAgain, sweepCalls } from "./sweep";

const db = () => getDb();
const HOUR = 60 * 60_000;
let org: Org;
const calls = (n: number) =>
  db().insert(brainCalls).values(
    Array.from({ length: n }, (_, i) => ({
      organisationId: org.id,
      meetingId: `mtg_${org.id}_${i}`,
      status: "waiting" as const,
      contentHash: i.toString(16).padStart(64, "0"),
      waitingFor: "identity",
      payload: { title: "Weekly", startedAt: "2026-12-01T09:00:00Z", durationSec: 60, sourceUrl: null, attendees: [], summary: null, notes: "We spoke." },
      emittedAt: new Date(),
      forgetAt: new Date(Date.now() + 14 * 24 * HOUR),
    })),
  );
const queued = async () => (await db().select().from(jobOutbox).where(eq(jobOutbox.kind, LISTEN_JOB))).filter((j) => j.payload.organisationId === org.id).length;

beforeEach(async () => {
  await db().delete(jobOutbox);
  org = await seedOrg();
});

it("asks about every waiting call, the first batch now and the rest from the hourly sweep", async () => {
  await calls(250);
  const at = new Date();
  await askWaitingAgain(db(), org.id, at);
  expect(await queued()).toBe(200);
  expect(await db().select().from(brainCalls).where(and(eq(brainCalls.organisationId, org.id), isNotNull(brainCalls.placeAfter)))).toHaveLength(50);
  await sweepCalls(db(), new Date(at.getTime() + HOUR));
  expect(await queued()).toBe(250);
});

it("asks again by itself while the agent is switched off, so one switched back on finds its calls", async () => {
  const admin = await seedPerson(org, { role: "admin" });
  const agentId = newId("usr");
  await db().insert(users).values({ id: agentId, organisationId: org.id, kind: "agent", ownerUserId: admin.id, email: `${agentId.toLowerCase()}@agents.test`, name: "Brain", role: "member", deactivatedAt: new Date() });
  await db().insert(brainOrgSettings).values({ organisationId: org.id, identityUserId: agentId });
  await setOrgBrain(db(), admin, "listen", { on: true });
  await calls(1);
  expect(await fileCall(db(), org.id, `mtg_${org.id}_0`)).toEqual({ status: "waiting", waitingFor: "identity" });
  const before = await queued();
  await sweepCalls(db(), new Date(Date.now() + 7 * HOUR));
  expect(await queued()).toBe(before + 1);
});
