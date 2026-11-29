import { beforeEach, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { resetDb } from "@/lib/test/db";
import { resetWebhookConnection } from "@/lib/inbox/persist";

/**
 * Full review (security I2): the reviewer's proof (`security-evidence-unsigned-flood.int.test.ts`), turned round. An
 * anonymous, unsigned POST to a callback route was written to Postgres — 60 KB body and every header, under the
 * driver's adapter-connection lock — before it was refused, with no rate limit and nothing ever deleting it. 40 posts
 * to each of the 10 routes from one address stored 400 rows. Now every voice route rate-limits an unverified request
 * before anything is written (`voice-unverified`, 30 a minute an address), and what it keeps of one it refuses is
 * evidence only: the reason, the body's size and hash, the address — never the bytes or the headers.
 */
beforeEach(async () => { await resetDb(); resetWebhookConnection(); });
const body = "x=" + "A".repeat(60_000) + "&Cookie=leak";
async function hit(route: string, n: number) {
  const mods: Record<string, () => Promise<{ POST: (r: NextRequest) => Promise<Response> }>> = {
    "call-status": () => import("./call-status/route"), "conference-status": () => import("./conference-status/route"),
    "recording-status": () => import("./recording-status/route"), "voicemail-done": () => import("./voicemail-done/route"),
    "agent-join": () => import("./agent-join/route"), "dial-action": () => import("./dial-action/route"),
    "telnyx/call-status": () => import("./telnyx/call-status/route"), "telnyx/conference-status": () => import("./telnyx/conference-status/route"),
    "telnyx/recording-status": () => import("./telnyx/recording-status/route"), "telnyx/voicemail-done": () => import("./telnyx/voicemail-done/route") };
  const { POST } = await mods[route]();
  const codes: number[] = [];
  for (let i = 0; i < n; i++) codes.push((await POST(new NextRequest(`https://calls.test.invalid/api/voice/${route}`, { method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": "203.0.113.9", "x-attacker-header": "anything" }, body })) as Response).status);
  return codes;
}
it("unsigned callbacks are rate-limited before anything is written, and what is kept of one refused is evidence, not its bytes", async () => {
  const all: number[] = [];
  for (const r of ["call-status", "conference-status", "recording-status", "voicemail-done", "agent-join", "dial-action",
                   "telnyx/call-status", "telnyx/conference-status", "telnyx/recording-status", "telnyx/voicemail-done"]) {
    const codes = await hit(r, 40);
    expect(codes.every(c => c === 403 || c === 429)).toBe(true);
    all.push(...codes);
  }
  // One address, one budget across every voice route: the first 30 are refused (403), the rest are not even read (429).
  expect(all.filter(c => c === 403)).toHaveLength(30);
  expect(all.filter(c => c === 429)).toHaveLength(370);
  const [row] = await db.execute<{ n: number; bytes: number }>(sql`SELECT count(*)::int AS n,
    COALESCE(max(pg_column_size(body) + COALESCE(pg_column_size(headers), 0)), 0)::int AS bytes FROM raw_payloads`);
  expect(row.n).toBe(30);
  expect(row.bytes).toBeLessThan(2_000);
  expect(await db.execute(sql`SELECT 1 FROM raw_payloads WHERE headers IS NOT NULL OR body ? 'bytes' OR body::text LIKE '%AAAA%'`)).toHaveLength(0);
  const [kept] = await db.execute<{ body: Record<string, unknown> }>(sql`SELECT body FROM raw_payloads LIMIT 1`);
  expect(kept.body).toMatchObject({ signatureVerified: "no", size: body.length, sha256: expect.stringMatching(/^[0-9a-f]{64}$/), ip: "203.0.113.9" });
  expect(await db.execute(sql`SELECT 1 FROM observation_inbox WHERE state <> 'refused' OR signature_verified <> 'no'`)).toHaveLength(0);
});
