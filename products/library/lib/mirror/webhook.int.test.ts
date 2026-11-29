/**
 * The webhook (§5.7) through its route: a signed push to the followed branch asks for one run, and a
 * bad signature, another branch and a replayed delivery are each refused without asking for one.
 */
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST } from "@/app/api/mirrors/[spaceId]/github/route";
import { getDb } from "@/lib/db/client";
import { jobOutbox, mirrorDeliveries } from "@/lib/db/schema";
import { seedOrg, seedPerson } from "@/lib/test/shell-factories";
import { MIRROR_JOB } from "./jobs";
import { mirroredSpace, removeTemp, Upstream, webhookSecret } from "./test-fixtures";
import { pruneDeliveries, signDelivery } from "./webhook";

const db = () => getDb();
let space: { id: string };
let secret: string;
/** GitHub's delivery ids are unique: so are these, run after run against one database. */
const first = crypto.randomUUID();

beforeAll(async () => {
  const admin = await seedPerson(await seedOrg(), { role: "admin" });
  const up = new Upstream();
  up.write("docs/a.md", "# A\n");
  up.push("A", { name: "Ada", email: admin.email }, "2026-09-01T10:00:00Z");
  space = await mirroredSpace(admin, up.bare, ["docs/**"]);
  secret = await webhookSecret(space.id);
  // Only the runs these deliveries ask for: not the one setting the mirror up asked for.
  await db().delete(jobOutbox).where(and(eq(jobOutbox.kind, MIRROR_JOB), sql`${jobOutbox.payload}->>'spaceId' = ${space.id}`));
});

afterAll(removeTemp);

async function deliver(opts: { spaceId?: string; event?: string; delivery?: string; body?: string; sign?: string | null }) {
  const body = opts.body ?? JSON.stringify({ ref: "refs/heads/main", after: "0".repeat(40) });
  const headers: Record<string, string> = { "x-github-event": opts.event ?? "push", "x-github-delivery": opts.delivery ?? crypto.randomUUID(), "content-type": "application/json" };
  const signature = opts.sign === undefined ? signDelivery(secret, body) : opts.sign;
  if (signature) headers["x-hub-signature-256"] = signature;
  const res = await POST(new Request("http://localhost/api/mirrors/x/github", { method: "POST", headers, body }), { params: Promise.resolve({ spaceId: opts.spaceId ?? space.id }) });
  return { status: res.status, message: ((await res.json()) as { message: string }).message };
}

const runsAsked = async () => (await db().select({ id: jobOutbox.id }).from(jobOutbox).where(and(eq(jobOutbox.kind, MIRROR_JOB), sql`${jobOutbox.payload}->>'spaceId' = ${space.id}`))).length;

describe("the webhook", () => {
  it("a signed push to the followed branch asks for one run", async () => {
    expect(await deliver({ delivery: first })).toEqual({ status: 202, message: "Mirroring." });
    expect(await runsAsked()).toBe(1);
  });

  it("refuses a bad signature, a missing one, and one made with another secret", async () => {
    const body = JSON.stringify({ ref: "refs/heads/main" });
    expect((await deliver({ body, sign: signDelivery(secret, `${body} `) })).status).toBe(401);
    expect((await deliver({ body, sign: null })).status).toBe(401);
    expect((await deliver({ body, sign: signDelivery("another secret", body) })).status).toBe(401);
    expect((await deliver({ body, sign: "sha256=" })).status).toBe(401);
    expect(await runsAsked()).toBe(1);
    // A refused delivery is not taken, so its id is still free for the real one.
    const deliveries = await db().select().from(mirrorDeliveries).where(eq(mirrorDeliveries.spaceId, space.id));
    expect(deliveries.map((d) => d.deliveryId)).toEqual([first]);
  });

  it("refuses a push to another branch", async () => {
    const r = await deliver({ body: JSON.stringify({ ref: "refs/heads/feature" }) });
    expect(r).toEqual({ status: 202, message: "Ignored: a push to refs/heads/feature, and this mirror follows main." });
    expect((await deliver({ body: JSON.stringify({ ref: "refs/tags/main" }) })).status).toBe(202);
    expect(await runsAsked()).toBe(1);
  });

  it("refuses a replayed delivery", async () => {
    expect(await deliver({ delivery: first })).toEqual({ status: 409, message: "This delivery was taken already." });
    expect(await runsAsked()).toBe(1);
  });

  it("answers a ping, ignores other events, and knows no mirror it does not have", async () => {
    expect((await deliver({ event: "ping" })).status).toBe(200);
    expect((await deliver({ event: "issues" })).status).toBe(202);
    expect((await deliver({ body: "payload=%7B%7D" })).status).toBe(400);
    expect((await deliver({ spaceId: "spc_nothinghere0000000" })).status).toBe(404);
    expect((await deliver({ delivery: "" })).status).toBe(400);
    expect(await runsAsked()).toBe(1);
  });

  it("refuses a push older than the days delivery ids are kept, by the push's own signed time", async () => {
    const at = (daysAgo: number) => Math.floor(Date.now() / 1000) - daysAgo * 86_400;
    const old = JSON.stringify({ ref: "refs/heads/main", repository: { pushed_at: at(31) } });
    expect(await deliver({ body: old })).toEqual({ status: 409, message: "This push is older than the 30 days Vulpes keeps delivery ids, so it is refused as a replay." });
    expect(await runsAsked()).toBe(1);
    expect((await deliver({ body: JSON.stringify({ ref: "refs/heads/main", repository: { pushed_at: at(1) } }) })).status).toBe(202);
    expect(await runsAsked()).toBe(2);
  });

  it("prunes delivery ids past their days, and keeps the recent ones", async () => {
    const stale = crypto.randomUUID();
    await db().insert(mirrorDeliveries).values({ deliveryId: stale, organisationId: (await db().select().from(mirrorDeliveries).where(eq(mirrorDeliveries.deliveryId, first)))[0]!.organisationId, spaceId: space.id, receivedAt: new Date(Date.now() - 31 * 86_400_000) });
    expect(await pruneDeliveries(db(), { retentionDays: 30 })).toBeGreaterThanOrEqual(1);
    const ids = (await db().select().from(mirrorDeliveries).where(eq(mirrorDeliveries.spaceId, space.id))).map((d) => d.deliveryId);
    expect(ids).not.toContain(stale);
    expect(ids).toContain(first);
  });
});
