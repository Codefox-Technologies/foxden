import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { feedSigningPayload, TIMESTAMP_HEADER } from "@codefox/shared/contracts/feed-client.ts";
import { SIGNATURE_HEADER, verifySignature } from "@codefox/shared/contracts/hmac.ts";
import { decideAccess, refreshAccessNow } from "@/lib/access/feed";
import { env } from "@/lib/config/env";
import { client, collabUp, paragraphs, sleep, spawnCollab, storedDoc, token, type, until, type TestClient } from "@/lib/test/collab";
import { seedOrg, seedPage, seedPerson, seedSpace } from "@/lib/test/shell-factories";

// Foxden Admin switching someone off reaches their open collab sockets. Admin's decision used to
// live in the app's memory: the app refused the person's requests while the collab service, another
// process, kept their sockets open and their typing saved. The fold now lives in the database
// (lib/access/store.ts, 0015), and a change to it is announced on `library_access` like 0014's.
// Here the collab service is its own process, as deployed (collab/server.ts), and Admin is a real
// HTTP server both processes can poll; "the app" is this process folding the feed as a request would.

const FEED_SECRET = "collab-admin-feed-secret-of-at-least-32-chars";
const cursor = (n: number) => String(n).padStart(20, "0");
const feed: Array<Record<string, unknown>> = [];
let admin: http.Server;
let origin: string;
const saved: Record<string, string | undefined> = {};

async function freePort(): Promise<number> {
  const probe = http.createServer();
  await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((r) => probe.close(() => r()));
  return port;
}

beforeAll(async () => {
  // Admin's access-change feed, signed as Admin signs it and checked as Admin checks a request.
  admin = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://admin");
    const signed = verifySignature(feedSigningPayload(String(req.headers[TIMESTAMP_HEADER]), url.pathname + url.search), FEED_SECRET, String(req.headers[SIGNATURE_HEADER]));
    if (url.pathname !== "/api/feed/access-changes" || !signed) return void res.writeHead(401).end();
    const since = url.searchParams.get("since")!;
    const entries = feed.filter((e) => (e.cursor as string) > since);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ entries, nextCursor: entries.at(-1)?.cursor ?? since, servedAt: new Date().toISOString() }));
  });
  await new Promise<void>((r) => admin.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(admin.address() as AddressInfo).port}`;
  const pairing = { CODEFOX_AUTH_ORIGIN: origin, CODEFOX_AUTH_FEED_SECRET: FEED_SECRET, ACCESS_ENFORCEMENT: "enforce" };
  for (const k of Object.keys(pairing)) saved[k] = process.env[k];
  Object.assign(process.env, pairing);
  expect(env().CODEFOX_AUTH_ORIGIN).toBe(origin); // nothing read the environment before this
});

afterAll(async () => {
  await new Promise<void>((r) => admin.close(() => r()));
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const granted = (identityId: string, userId: string) => ({
  kind: "granted",
  orgId: "org_admin",
  id: `grt_${feed.length + 1}`,
  identityId,
  app: "library",
  externalUserId: userId,
  grantedAt: new Date(Date.now() - 60_000).toISOString(),
  role: "member",
  expiresAt: null,
  cursor: cursor(feed.length + 1),
});
const revoked = (identityId: string, userId: string) => ({
  kind: "revoked",
  orgId: "org_admin",
  id: `rev_${feed.length + 1}`,
  identityId,
  app: "library",
  externalUserId: userId,
  revokedAt: new Date().toISOString(),
  reason: "identity_suspended",
  cursor: cursor(feed.length + 1),
});

/** How the socket `c` has open now closes. */
function nextClose(c: TestClient): Promise<number> {
  const [ws] = [...c.net.open];
  return new Promise((resolve) => ws!.addEventListener("close", (ev) => resolve((ev as CloseEvent).code)));
}

describe("Foxden Admin switching someone off", () => {
  it("closes that person's open collab sockets within seconds of the app refusing them, and nobody else's", async () => {
    const org = await seedOrg();
    const ada = await seedPerson(org, { name: "Ada Lovelace" });
    const ben = await seedPerson(org, { name: "Ben Bright" });
    const space = await seedSpace(org, { visibility: "private", members: [[ada.id, "manage"], [ben.id, "edit"]] });
    const page = await seedPage(org, space.id, { authorId: ada.id, markdown: "Start.\n" });
    feed.push(granted("idn_ada", ada.id));
    feed.push(granted("idn_ben", ben.id));
    await refreshAccessNow();
    expect(await decideAccess(ada.id)).toMatchObject({ allow: true });

    const port = await freePort();
    const collab = spawnCollab({ COLLAB_PORT: String(port), GIT_SHA: "admin-access-test" });
    const url = `ws://127.0.0.1:${port}/collab`;
    const team: TestClient[] = [];
    try {
      await collabUp(port);
      const a = client(url, { userId: ada.id, organisationId: org.id, pageId: page.id });
      const b = client(url, { userId: ben.id, organisationId: org.id, pageId: page.id });
      team.push(a, b);
      await until(() => a.provider.snapshot.status === "saved" && b.provider.snapshot.status === "saved", 20_000, "both connected");
      type(a.provider.doc, "ADA-BEFORE");
      await until(() => paragraphs(b.provider.doc).includes("ADA-BEFORE") && a.provider.snapshot.status === "saved", 10_000, "Ada's edit saved");

      // Admin suspends Ada. A request to the app folds it, and the app refuses her from then on.
      const closed = nextClose(a);
      const bClosed = nextClose(b).then(() => "closed");
      feed.push(revoked("idn_ada", ada.id));
      await refreshAccessNow();
      const refusedAt = Date.now();
      expect(await decideAccess(ada.id)).toMatchObject({ allow: false, reason: "grant_revoked" });

      // The other process sees it: Ada's socket is closed as unauthorised, within seconds.
      expect(await Promise.race([closed, sleep(3000).then(() => "still open")])).toBe(4401);
      expect(Date.now() - refusedAt).toBeLessThan(3000);
      // Her provider comes back with a fresh token (the helper mints one the app would not), and is refused as it joins.
      type(a.provider.doc, "ADA-AFTER");
      await sleep(1500);
      expect(a.provider.snapshot.status).not.toBe("saved");
      expect(paragraphs(await storedDoc(page.id))).not.toContain("ADA-AFTER");

      // Ben is untouched: the same socket, still saving.
      expect(await Promise.race([bClosed, sleep(10).then(() => "open")])).toBe("open");
      type(b.provider.doc, "BEN-AFTER");
      await until(() => b.provider.snapshot.status === "saved" && b.provider.snapshot.unsaved === false, 10_000, "Ben's edit saved");
      expect(paragraphs(await storedDoc(page.id))).toEqual(expect.arrayContaining(["ADA-BEFORE", "BEN-AFTER"]));
    } catch (err) {
      console.error(collab.stderr.join(""));
      throw err;
    } finally {
      for (const c of team) c.provider.destroy();
      collab.child.kill("SIGTERM");
      await collab.exited;
    }
  }, 60_000);

  it("refuses a person Admin has switched off as they join, with a token the page would still grant", async () => {
    const org = await seedOrg();
    const eve = await seedPerson(org, { name: "Eve" });
    const space = await seedSpace(org, { visibility: "private", members: [[eve.id, "manage"]] });
    const page = await seedPage(org, space.id, { authorId: eve.id, markdown: "Start.\n" });
    feed.push(granted("idn_eve", eve.id));
    feed.push(revoked("idn_eve", eve.id));
    await refreshAccessNow();

    const port = await freePort();
    const collab = spawnCollab({ COLLAB_PORT: String(port), GIT_SHA: "admin-access-test" });
    try {
      await collabUp(port);
      const t = await token({ userId: eve.id, organisationId: org.id, pageId: page.id });
      const ws = new WebSocket(`ws://127.0.0.1:${port}/collab?token=${encodeURIComponent(t)}`);
      const code = await Promise.race([new Promise<number>((resolve) => (ws.onclose = (ev) => resolve(ev.code))), sleep(5000).then(() => "joined")]);
      ws.close();
      expect(code).toBe(4401);
    } finally {
      collab.child.kill("SIGTERM");
      await collab.exited;
    }
  }, 60_000);
});
