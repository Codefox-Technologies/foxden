/**
 * A client's projects at the client door Library keeps. The attacks: an address let in for another client, a contact
 * switched off here, a link used twice or late, and a browser still signed in after its person was shut out.
 */
import { sql } from "drizzle-orm";
import { beforeEach, expect, it, vi } from "vitest";
import { askerOf } from "@codefox/shared/testing/suite-door.ts";

const SECRET = vi.hoisted(() => {
  process.env.LIBRARY_ORIGIN = "https://library.test.invalid";
  return (process.env.LIBRARY_FILES_SECRET = "sechura-library-files-secret-0123456789abcdef");
});
const { doorEnded, doorHolds, doorOpen } = await import("@codefox/shared/suite/client-door-messages.ts");
const { one, withCommandTx, withReadSnapshot } = await import("@/lib/db/tx");
const { createRecord } = await import("@/lib/core/records/commands");
const { run } = await import("@/lib/test/factories");
const { drainJobs } = await import("@/lib/test/jobs");
const { consumePortalLink } = await import("./auth/magic-link");
const { canonicalPortalOrigin } = await import("./auth/request");
const { portalActorFromToken } = await import("./auth/session");
const { setPortalEnabled } = await import("./auth/settings");
const { world } = await import("./test-support");
const { POST } = await import("@/app/api/suite/call/route");
const ask = askerOf(POST, "sechura", { library: SECRET });

let w: Awaited<ReturnType<typeof world>>;
const who = (email: string, ...companyIds: string[]) => ({ email, companyIds });
const portal = (on: boolean) => withCommandTx((tx) => setPortalEnabled(tx, w.seed.admin, on));
const holds = async (email: string, ...companyIds: string[]) => {
  const said = await ask("library", doorHolds, who(email, ...companyIds));
  if (!said.ok) throw new Error(JSON.stringify(said));
  return said.data;
};

beforeEach(async () => {
  w = await world();
  await portal(true);
  await withCommandTx(async (tx) => {
    await tx.execute(sql`UPDATE client_account SET fennec_company_id = 'cmp_acme' WHERE id = ${w.a.id}`);
    await tx.execute(sql`UPDATE client_account SET fennec_company_id = 'cmp_bolt' WHERE id = ${w.b.id}`);
  });
  await run(w.seed.admin, (ctx) => createRecord(ctx, { board: "jobs", title: "Fit the shelves", clientAccount: "acme", values: { client_visible: true } }));
  await drainJobs();
});

it("shows a contact the boards the portal shows them, for the clients they are let in for alone", async () => {
  const mine = await holds(w.ca.email, "cmp_acme");
  expect(mine.shared.map((b) => b.id).length).toBeGreaterThan(0);
  expect(await holds(w.ca.email, "cmp_bolt")).toEqual({ waiting: [], shared: [] });
  expect(await holds("nobody@example.test", "cmp_acme")).toEqual({ waiting: [], shared: [] });
  await portal(false);
  expect(await holds(w.ca.email, "cmp_acme")).toEqual({ waiting: [], shared: [] });
});

it("gives a way in that works once, and none to another client's board", async () => {
  const board = (await holds(w.ca.email, "cmp_acme")).shared[0]!;
  const said = await ask("library", doorOpen, { ...who(w.ca.email, "cmp_acme"), what: "shared", id: board.id });
  if (!said.ok || said.data.state !== "open") throw new Error(JSON.stringify(said));
  const url = new URL(said.data.url);
  expect(url.searchParams.get("next")).toBe(`/portal/b/${board.id}`);
  const origin = await withReadSnapshot((tx) => canonicalPortalOrigin(tx, w.ca.workspaceId));
  const token = url.searchParams.get("token")!;
  const link = await withReadSnapshot((tx) => one<{ s: number }>(tx, sql`SELECT extract(epoch FROM expires_at - now())::int AS s FROM portal_magic_link WHERE kind = 'door' ORDER BY created_at DESC LIMIT 1`));
  expect(link!.s).toBeLessThanOrEqual(120);
  expect(await consumePortalLink(token, origin, null)).toMatchObject({ ok: true, principalId: w.ca.principalId });
  expect(await consumePortalLink(token, origin, null)).toMatchObject({ ok: false });
  expect(await ask("library", doorOpen, { ...who(w.cb.email, "cmp_bolt"), what: "shared", id: board.id })).toMatchObject({ data: { state: "gone" } });
});

it("ends the portal sign-in of somebody shut out, at that client alone", async () => {
  const board = (await holds(w.ca.email, "cmp_acme")).shared[0]!;
  const said = await ask("library", doorOpen, { ...who(w.ca.email, "cmp_acme"), what: "shared", id: board.id });
  const token = new URL((said as { data: { url: string } }).data.url).searchParams.get("token")!;
  const origin = await withReadSnapshot((tx) => canonicalPortalOrigin(tx, w.ca.workspaceId));
  const session = (await consumePortalLink(token, origin, null)) as { session: { token: string } };
  expect(await portalActorFromToken(session.session.token, origin)).not.toBeNull();
  expect(await ask("library", doorEnded, { email: w.ca.email, companyId: "cmp_bolt" })).toEqual({ ok: true, data: { ended: 0 } });
  expect(await ask("library", doorEnded, { email: w.ca.email, companyId: "cmp_acme" })).toEqual({ ok: true, data: { ended: 1 } });
  expect(await portalActorFromToken(session.session.token, origin)).toBeNull();
  expect(await holds(w.ca.email, "cmp_acme")).toEqual({ waiting: [], shared: [] });
  // The colleague beside them stays.
  expect((await holds(w.ca2.email, "cmp_acme")).shared.length).toBeGreaterThan(0);
});
