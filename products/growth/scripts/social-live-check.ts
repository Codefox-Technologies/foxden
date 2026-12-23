/**
 * The opt-in live check of Bluesky and Mastodon: never run by a test or by CI, only with throwaway
 * accounts made for it.
 *   SOCIAL_LIVE=1 DATABASE_URL=<a throwaway Growth database, migrated> BASE_URL=... APP_SECRET=... \
 *   BLUESKY_TEST_HANDLE=... BLUESKY_TEST_APP_PASSWORD=... \
 *   MASTODON_TEST_SERVER=... MASTODON_TEST_TOKEN=... npx tsx scripts/social-live-check.ts [--delete]
 * Every exchange is written as a fixture under `lib/social/networks/__fixtures__/<network>/live-*.json`
 * with each token, password, handle and account id masked, then the fixtures are grepped for the real
 * ones. `--delete` deletes the two posts afterwards.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const NEEDED = ["DATABASE_URL", "BLUESKY_TEST_HANDLE", "BLUESKY_TEST_APP_PASSWORD", "MASTODON_TEST_SERVER", "MASTODON_TEST_TOKEN"] as const;
const MARK = "0123456789abcdef";

async function main(): Promise<void> {
  if (process.env.SOCIAL_LIVE !== "1") throw new Error("Refused: this posts to real networks. Set SOCIAL_LIVE=1 with throwaway accounts made for it.");
  const missing = NEEDED.filter((k) => !process.env[k]);
  if (missing.length) throw new Error(`Refused: set ${missing.join(", ")}.`);
  if (process.env.SOCIAL_FAKE_DIR) throw new Error("Refused: unset SOCIAL_FAKE_DIR, so nothing here is a practice account.");
  const secrets = [process.env.BLUESKY_TEST_APP_PASSWORD!, process.env.MASTODON_TEST_TOKEN!, process.env.BLUESKY_TEST_HANDLE!.replace(/^@/, "")];

  const { liveTransport, setSocialTransportForTests } = await import("@/lib/social/http");
  const exchanges: Array<{ network: string; request: { method: string; url: string }; response: { status: number; body: string } }> = [];
  const scrub = (text: string) => {
    let out = text;
    for (const s of secrets) out = out.split(s).join(MARK);
    return out.replace(/eyJ[\w-]+\.[\w-]+\.[\w-]*/g, MARK).replace(/("(?:accessJwt|refreshJwt|access_token|client_secret|client_id)"\s*:\s*")[^"]+/g, `$1${MARK}`).replace(/did:plc:[a-z0-9]+/g, `did:plc:${MARK}`);
  };
  setSocialTransportForTests(async (req) => {
    const res = await liveTransport(req);
    const host = new URL(req.url).host;
    exchanges.push({ network: host.includes("bsky") || req.url.includes("/xrpc/") ? "bluesky" : "mastodon", request: { method: req.method, url: scrub(req.url) }, response: { status: res.status, body: scrub(res.text()) } });
    return res;
  }, { hostCheck: (await import("@codefox/shared/net/outbound.ts")).hostIsPublic });

  const { getDb, closeDb } = await import("@/lib/db/client");
  const { users, postTargets } = await import("@/lib/db/schema");
  const { eq } = await import("drizzle-orm");
  const { connectBluesky, connectMastodonToken } = await import("@/lib/social/accounts");
  const { createPost } = await import("@/lib/social/posts");
  const { releasePost } = await import("@/lib/social/release");
  const { runPostPublish } = await import("@/lib/social/publish");
  const { readPostResults } = await import("@/lib/social/figures");
  const { storeImage } = await import("@/lib/design/images");
  const sharp = (await import("sharp")).default;
  const db = getDb();
  try {
    const [person] = await db.insert(users).values({ id: `usr_live_${Date.now()}`, email: `live-check-${Date.now()}@example.invalid`, name: "Live check", role: "admin" }).returning();
    const bsky = await connectBluesky(db, person!, { whose: "company", handle: process.env.BLUESKY_TEST_HANDLE, appPassword: process.env.BLUESKY_TEST_APP_PASSWORD });
    if ("error" in bsky) throw new Error(`Bluesky: ${bsky.error}`);
    const masto = await connectMastodonToken(db, person!, { whose: "company", server: process.env.MASTODON_TEST_SERVER, token: process.env.MASTODON_TEST_TOKEN });
    if ("error" in masto) throw new Error(`Mastodon: ${masto.error}`);
    const png = await sharp({ create: { width: 1200, height: 800, channels: 3, background: { r: 140, g: 110, b: 80 } } }).png().toBuffer();
    const image = await storeImage(db, person!, { bytes: png, filename: "live-check.png" });
    if ("error" in image) throw new Error(image.error);
    const post = await createPost(db, person!, {
      text: `A test post from an app being built, deleted after a person looks at it (${new Date().toISOString()}).`,
      accountIds: [bsky.account.id, masto.account.id],
      media: [{ image_id: image.id, alt: "A plain brown square, a test picture." }],
      link: "https://example.com/",
    });
    if ("error" in post) throw new Error(post.error);
    const released = await releasePost(db, person!, post.id, { via: "screen" });
    if ("error" in released) throw new Error(released.error);
    await runPostPublish(db, post.id);
    // Lose one answer on purpose: the published Bluesky line goes back to "sent, answer lost"; find must
    // settle it.
    await db.update(postTargets).set({ state: "publishing", inDoubt: true, leaseUntil: new Date(Date.now() - 1000) }).where(eq(postTargets.accountId, bsky.account.id));
    await runPostPublish(db, post.id);
    const lines = await db.select().from(postTargets).where(eq(postTargets.postId, post.id));
    for (const l of lines) console.log(`${l.network}: ${l.state} ${l.remoteUrl ?? ""} attempts ${l.attempts}`);
    await readPostResults(db, person!, post.id, new Date(Date.now() + 11 * 60_000));
    const dir = path.join(process.cwd(), "lib/social/networks/__fixtures__");
    for (const network of ["bluesky", "mastodon"]) {
      mkdirSync(path.join(dir, network), { recursive: true });
      const file = path.join(dir, network, "live-check.json");
      writeFileSync(file, `${JSON.stringify({ source: `live ${new Date().toISOString().slice(0, 10)}`, exchanges: exchanges.filter((e) => e.network === network) }, null, 2)}\n`);
      const written = readFileSync(file, "utf8");
      const leaks = secrets.filter((s) => written.includes(s));
      if (leaks.length) throw new Error(`A secret reached ${file}: delete it.`);
    }
    if (process.argv.includes("--delete")) {
      const { socialRequest } = await import("@/lib/social/http");
      const { accountRow, credentialsOf } = await import("@/lib/social/accounts");
      for (const l of lines.filter((x) => x.remoteId)) {
        const account = (await accountRow(db, l.accountId))!;
        if (l.network === "bluesky") {
          const c = credentialsOf<{ pds: string; did: string; accessJwt: string }>(account)!;
          const res = await socialRequest({ method: "POST", url: `${c.pds}/xrpc/com.atproto.repo.deleteRecord`, headers: { "content-type": "application/json", authorization: `Bearer ${c.accessJwt}` }, body: JSON.stringify({ repo: c.did, collection: "app.bsky.feed.post", rkey: l.remoteId!.split("/").pop() }) });
          console.log(`bluesky: deleted (${res.status})`);
        } else {
          const c = credentialsOf<{ token: string }>(account)!;
          const res = await socialRequest({ method: "DELETE", url: `https://${account.server}/api/v1/statuses/${encodeURIComponent(l.remoteId!)}`, headers: { authorization: `Bearer ${c.token}` } });
          console.log(`mastodon: deleted (${res.status})`);
        }
      }
    }
  } finally {
    setSocialTransportForTests(null);
    await closeDb();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
