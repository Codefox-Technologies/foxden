/**
 * The opt-in live proof of ads through Zernio: never run by a test or by CI. It needs no database.
 *  PAID_LIVE=1 ZERNIO_TEST_KEY=... ZERNIO_TEST_EMAILS=a@codefox.ai,b@codefox.ai \
 *  [ZERNIO_TEST_ACCOUNT=<an ad account id>] [ZERNIO_TEST_TARGET=<a conversion destination id>] \
 *  [ZERNIO_TEST_CODE=<a test event code>] \
 *  BASE_URL=https://growth.example APP_SECRET=... npx tsx scripts/paid-live-zernio.ts
 * Every exchange is written as a fixture under `lib/paid/platforms/__fixtures__/zernio/live-*.json` with
 * the key, each address and hash, and every id masked; then it greps the fixtures for the key and the
 * addresses.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const MARK = "0123456789abcdef";

async function main(): Promise<void> {
  if (process.env.PAID_LIVE !== "1") throw new Error("Refused: this sends hashed addresses and a test conversion to real ad platforms. Set PAID_LIVE=1 with the owner's key and the team's own addresses.");
  const key = process.env.ZERNIO_TEST_KEY ?? "";
  const emails = (process.env.ZERNIO_TEST_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
  if (!key || !emails.length) throw new Error("Refused: set ZERNIO_TEST_KEY and ZERNIO_TEST_EMAILS (the team's own addresses).");
  if (process.env.PAID_FAKE_DIR) throw new Error("Refused: unset PAID_FAKE_DIR, so nothing here is a practice account.");

  const { hashEmail, sha256 } = await import("@/lib/paid/hash");
  const { liveAdsTransport, setAdsTransportForTests } = await import("@/lib/paid/http");
  const { probeKey, zernioPlatform } = await import("@/lib/paid/platforms/zernio");
  const { HEAD } = await import("@/lib/brand/head");
  const secrets = [key, ...emails, ...emails.map((e) => sha256(e))];
  const scrub = (text: string) => {
    let out = text;
    for (const s of secrets) out = out.split(s).join(MARK);
    // Zernio's ids (24 hex), the platforms' numeric ids and act_ ids, and any 64-hex hash left.
    return out.replace(/\b[0-9a-f]{64}\b/g, MARK).replace(/\b[0-9a-f]{24}\b/g, `${MARK}00000000`).replace(/act_\d+/g, `act_${MARK}`).replace(/\b\d{9,}\b/g, MARK);
  };
  const exchanges: Array<{ step: string; request: { method: string; url: string; body?: unknown }; response: { status: number; body: unknown } }> = [];
  let step = "key";
  const testCode = process.env.ZERNIO_TEST_CODE ?? "";
  setAdsTransportForTests(
    async (req) => {
      // Zernio forwards testCode as each platform's test code and stores nothing.
      const body = req.method === "POST" && req.url.endsWith("/v1/events") && testCode && req.body ? JSON.stringify({ ...JSON.parse(req.body), testCode }) : req.body;
      const res = await liveAdsTransport({ ...req, body });
      const text = res.text();
      exchanges.push({ step, request: { method: req.method, url: scrub(req.url), ...(body ? { body: JSON.parse(scrub(body)) } : {}) }, response: { status: res.status, body: text ? JSON.parse(scrub(text)) : null } });
      return res;
    },
    { hostCheck: (await import("@codefox/shared/net/outbound.ts")).hostIsPublic },
  );
  const say = (what: string, v: unknown) => console.log(`${what}: ${JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x))}`);
  const conn = { id: "acn_live", platform: "zernio" as const, creds: { key } };
  const now = new Date();

  say("key", await probeKey(key));
  step = "accounts";
  const reached = await zernioPlatform.listAccounts(conn);
  say("accounts reached", reached.map((a) => ({ platform: a.platform, name: a.name, currency: a.currency })));
  const pick = reached.find((a) => a.remoteId === process.env.ZERNIO_TEST_ACCOUNT) ?? reached[0];
  if (!pick) throw new Error("The key reaches no ad account: link one at Zernio and select it on its connection.");
  const account = { id: "aac_live", platform: pick.platform, remoteId: pick.remoteId, loginId: pick.loginId, name: pick.name, termsTicked: true, config: pick.config ?? {} };
  step = "check";
  say("check", await zernioPlatform.checkAccount(conn, account, now));

  step = "audience";
  const owner = `live-check-${now.getTime()}`;
  const list = await zernioPlatform.ensureList(conn, account, { name: `${HEAD.name} live check ${now.toISOString().slice(0, 10)}`, kind: "people", remoteId: null, owner }, now);
  say("list", list);
  const rows = emails.map((e, i) => ({ key: `team-${i}`, sent: { em: hashEmail(pick.platform, e) }, extra: { consent: "granted" as const } }));
  say("added", await zernioPlatform.changePeople(conn, account, list.remoteId, "add", rows, now));
  say("size", await zernioPlatform.listSize(conn, account, list.remoteId, now));
  say("removed one", await zernioPlatform.changePeople(conn, account, list.remoteId, "remove", rows.slice(0, 1), now));
  await zernioPlatform.emptyOrDeleteList(conn, account, list.remoteId, now);
  say("list deleted", list.remoteId);

  step = "conversion";
  const targets = pick.platform === "microsoft" ? [] : await zernioPlatform.listTargets(conn, account, now);
  say("targets", targets);
  const target = targets.find((t) => t.id === process.env.ZERNIO_TEST_TARGET) ?? targets.find((t) => t.active);
  // Only ever a test conversion: without a test code a real one would be counted by the platform, so
  // nothing is sent.
  if (!testCode) say("test conversion", "skipped: set ZERNIO_TEST_CODE (the platform's test event code) to send one as a test");
  else if (!target) say("test conversion", "skipped: no place for conversions on this account");
  else {
    const answers = await zernioPlatform.sendEvents(conn, account, { id: target.id, eventName: pick.platform === "meta" ? "Lead" : target.name }, [
      { id: `growth-live-check-${now.getTime()}`, name: "Lead", time: now, value: null, currency: null, emailSha256: sha256(emails[0]!), clickIds: {}, country: null, consent: "granted", sourceUrl: null, actionSource: "crm" },
    ], now);
    say("test conversion", answers);
  }

  step = "spend";
  const today = now.toISOString().slice(0, 10);
  const yesterday = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
  const spend = await zernioPlatform.readSpend(conn, account, yesterday, today, now);
  say("spend", { rows: spend.rows.length, pendingFrom: spend.pendingFrom, first: spend.rows[0] ?? null });

  const dir = path.join(process.cwd(), "lib/paid/platforms/__fixtures__/zernio");
  mkdirSync(dir, { recursive: true });
  const source = `live ${now.toISOString().slice(0, 10)}`;
  for (const name of [...new Set(exchanges.map((e) => e.step))]) {
    const file = path.join(dir, `live-${name}.json`);
    writeFileSync(file, `${JSON.stringify({ source, exchanges: exchanges.filter((e) => e.step === name).map(({ request, response }) => ({ request, response })) }, null, 2)}\n`);
    const written = readFileSync(file, "utf8");
    for (const s of secrets) if (written.includes(s)) throw new Error(`${file} still holds a secret or an address: look at it before keeping it.`);
    console.log(`wrote ${file}`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
