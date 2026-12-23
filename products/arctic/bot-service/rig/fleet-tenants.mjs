// Tenant isolation on a shared fleet, end to end: two replicas on one volume, two tenants and the operator. It
// writes /app/* and /etc/hosts and needs a throwaway certificate, so run it in a throwaway container:
// mkdir -p /tmp/rig-tls && openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 1 -subj
// /CN=rig \
// -addext "subjectAltName=DNS:meet.acme.rig.test,DNS:meet.globex.rig.test" -keyout /tmp/rig-tls/key.pem -out
// /tmp/rig-tls/cert.pem
// docker run --rm -v "$PWD":/src:ro -v /tmp/rig-tls:/tls:ro -w /src node:24-alpine node rig/fleet-tenants.mjs
import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { request } from "node:http";
import { createServer } from "node:https";
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const stubs = mkdtempSync(join(tmpdir(), "fleet-stubs-"));
for (const [name, body] of [["Xvfb", "exec sleep 3600"], ["ffmpeg", "exec sleep 3600"], ["pactl", "exit 0"], ["pulseaudio", "exit 0"]]) {
  writeFileSync(join(stubs, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(stubs, name), 0o755);
}

const FLEET = "e2e-fleet-key-0123456789abcdef0123";
const OP = "e2e-operator-secret-0123456789abcd";
const key = (t, n) => { const p = `ft1.${t}.${n}`; return `${p}.${createHmac("sha256", FLEET).update(p).digest("hex")}`; };
const ACME = key("acme", 1), GLOBEX = key("globex", 1);
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? "  " + detail : ""}`); };

const callbacks = [];
appendFileSync("/etc/hosts", "127.0.0.1 meet.acme.rig.test meet.globex.rig.test\n");
createServer({ key: readFileSync("/tls/key.pem"), cert: readFileSync("/tls/cert.pem") }, (req, res) => {
  let body = ""; req.on("data", (c) => (body += c)); req.on("end", () => {
    callbacks.push({ path: req.url, sig: req.headers["x-bot-signature"], body }); res.end("{}");
  });
}).listen(443, "127.0.0.1");

const env = { ...process.env, PATH: `${stubs}:${process.env.PATH}`, HOST: "127.0.0.1", BOT_SERVICE_SECRET: OP, BOT_FLEET_KEY: FLEET, BOT_SESSION_KEEPER: "0", FLEET_TENANT_ROOT: "rig.test", NODE_EXTRA_CA_CERTS: "/tls/cert.pem" };
const procs = [8787, 8788].map((port) => spawn("node_modules/.bin/tsx", ["src/server.ts"], { cwd: "/src", env: { ...env, PORT: String(port) }, stdio: ["ignore", "ignore", "inherit"] }));
const A = "http://127.0.0.1:8787", B = "http://127.0.0.1:8788";
for (let i = 0; i < 60; i++) { try { await fetch(`${A}/health`); await fetch(`${B}/health`); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }

const call = async (base, path, secret, init = {}) => {
  const r = await fetch(base + path, { ...init, headers: { ...(init.body ? { "content-type": "application/json" } : {}), ...(secret ? { "x-bot-secret": secret } : {}), ...(init.headers || {}) } });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const own = (secret) => (secret === ACME ? "https://meet.acme.rig.test/" : secret === GLOBEX ? "https://meet.globex.rig.test/" : "http://127.0.0.1:9/");
const create = (base, secret, meetingId, callbackUrl = own(secret) + meetingId) => call(base, "/bots", secret, { method: "POST", body: JSON.stringify({ meetingUrl: "https://meet.google.com/abc-defg-hij", meetingId, callbackUrl }) });

for (const url of ["https://meet.globex.rig.test/x", "http://meet.acme.rig.test/x", "https://meet.acme.rig.test:8443/x", "http://127.0.0.1:9999/x", "https://u:p@meet.acme.rig.test/x"]) {
  const r = await create(A, ACME, "m_bad", url);
  check(`acme may not call back to ${url}`, r.status === 400 && r.json?.error === "callback_not_allowed", JSON.stringify(r));
}

// Acme's plan is one bot, across both replicas.
const [a1, a2] = await Promise.all([create(A, ACME, "m_acme_1"), create(B, ACME, "m_acme_2")]);
const statuses = [a1.status, a2.status].sort();
check("acme gets one bot across the two replicas, the second is tenant_at_capacity", statuses[0] === 201 && statuses[1] === 429 && [a1, a2].some((r) => r.json?.error === "tenant_at_capacity"), JSON.stringify([a1, a2].map((r) => [r.status, r.json])));
const acmeBot = a1.status === 201 ? { base: A, id: a1.json.id } : { base: B, id: a2.json.id };
const otherBase = acmeBot.base === A ? B : A;
const g1 = await create(otherBase, GLOBEX, "m_globex_1");
check("globex is not held to acme's plan", g1.status === 201, JSON.stringify(g1));

const gGet = await call(acmeBot.base, `/bots/${acmeBot.id}`, GLOBEX);
check("globex cannot read acme's bot", gGet.status === 404 && !gGet.json?.ended && !gGet.json?.meetingId, JSON.stringify(gGet));
const anonGet = await call(acmeBot.base, `/bots/${acmeBot.id}`, null);
check("nobody without a key can read a tenant's bot", anonGet.status === 404 && !anonGet.json?.meetingId, JSON.stringify(anonGet));
const opGet = await call(acmeBot.base, `/bots/${acmeBot.id}`, OP);
check("the operator cannot read acme's bot either", opGet.status === 404 && !opGet.json?.ended, JSON.stringify(opGet));
const gDel = await call(acmeBot.base, `/bots/${acmeBot.id}`, GLOBEX, { method: "DELETE" });
check("globex cannot stop acme's bot", gDel.status === 404, JSON.stringify(gDel));
const gRec = await call(acmeBot.base, `/bots/${acmeBot.id}/recording`, GLOBEX, { method: "POST", body: JSON.stringify({ action: "stop" }) });
check("globex cannot steer acme's recorder", gRec.status === 404, JSON.stringify(gRec));
const aGet = await call(acmeBot.base, `/bots/${acmeBot.id}`, ACME);
check("acme reads its own bot (live, or ended with its own reason)", aGet.status === 200 ? aGet.json.meetingId?.startsWith("m_acme") : !!aGet.json?.ended, JSON.stringify(aGet).slice(0, 200));

mkdirSync("/app/recordings/tenants/acme", { recursive: true });
writeFileSync("/app/recordings/tenants/acme/bot_acmerec.mp4", "acme");
writeFileSync("/app/recordings/bot_oprec.mp4", "op");
const list = async (s) => (await call(A, "/recordings", s)).json?.recordings?.map((r) => r.stem) ?? [];
check("each caller lists only its own recordings", JSON.stringify(await list(ACME)) === '["bot_acmerec"]' && JSON.stringify(await list(GLOBEX)) === "[]" && JSON.stringify(await list(OP)) === '["bot_oprec"]');
check("globex cannot fetch acme's recording", (await call(A, "/recordings/bot_acmerec", GLOBEX)).status === 404);
check("globex cannot fetch the operator's recording", (await call(A, "/recordings/bot_oprec", GLOBEX)).status === 404);
check("acme fetches its own recording", (await fetch(`${A}/recordings/bot_acmerec`, { headers: { "x-bot-secret": ACME } })).status === 200);
const gDelRec = await call(A, "/recordings/bot_acmerec", GLOBEX, { method: "DELETE" });
check("globex's delete of acme's recording removes nothing", gDelRec.json?.removed === false && (await list(ACME)).length === 1);

check("a tenant cannot drive or read the notetaker's sign-in", (await call(A, "/connect/status", ACME)).status === 403 && (await call(A, "/connect/stop", ACME, { method: "POST", body: "{}" })).status === 403);
check("the operator can read it", (await call(A, "/connect/status", OP)).status === 200);
check("only the operator fires the camera beat, which reaches every tenant's meetings", (await call(A, "/debug/camera-beat", ACME, { method: "POST", body: "{}" })).status === 401 && (await call(A, "/debug/camera-beat", OP, { method: "POST", body: "{}" })).status === 200);
check("a forged plan in a key is refused", (await create(A, ACME.replace("ft1.acme.1.", "ft1.acme.9."), "m_forged")).status === 401);

for (let i = 0; i < 40 && !(callbacks.some((c) => c.path.startsWith("/m_acme")) && callbacks.some((c) => c.path.startsWith("/m_globex"))); i++) await new Promise((r) => setTimeout(r, 500));
const mac = (k, b) => createHmac("sha256", k).update(b).digest("hex");
const acmeCb = callbacks.filter((c) => c.path.startsWith("/m_acme"));
const globexCb = callbacks.filter((c) => c.path.startsWith("/m_globex"));
check("acme's callbacks verify with acme's key and no other", acmeCb.length > 0 && acmeCb.every((c) => c.sig === mac(ACME, c.body) && c.sig !== mac(OP, c.body) && c.sig !== mac(GLOBEX, c.body)), `${acmeCb.length} callbacks`);
check("globex's callbacks verify with globex's key", globexCb.length > 0 && globexCb.every((c) => c.sig === mac(GLOBEX, c.body)), `${globexCb.length} callbacks`);

// The worker cannot start Chrome here, so the bot fails fast and frees its slot.
for (let i = 0; i < 40; i++) { const r = await call(acmeBot.base, `/bots/${acmeBot.id}`, ACME); if (r.status === 404) break; await new Promise((r) => setTimeout(r, 500)); }
await new Promise((r) => setTimeout(r, 4000));
const again = await create(otherBase === A ? B : A, ACME, "m_acme_3");
check("acme's slot is free again once its bot has ended", again.status === 201 || again.json?.error !== "tenant_at_capacity", JSON.stringify(again));

// The transcribe routes: acme's plan (one) at a time, across the fleet; globex is not held to it.
const slowUpload = () => new Promise((resolve) => {
  const req = request(`${A}/transcribe`, { method: "POST", headers: { "x-bot-secret": ACME, "content-type": "audio/flac", "content-length": "1000" } });
  req.on("error", () => {});
  req.write("x");
  setTimeout(() => resolve(req), 500);
});
const held = await slowUpload();
const busy = await call(B, "/transcribe/live", ACME, { method: "POST", body: undefined, headers: { "content-type": "audio/wav" } });
const busyWhole = await fetch(`${B}/transcribe`, { method: "POST", headers: { "x-bot-secret": ACME, "content-type": "audio/flac", "content-length": "1" }, body: "x" });
check("acme's second whole-file transcription waits while its first runs, on any replica", busyWhole.status === 503 && (await busyWhole.json()).error === "tenant_transcribe_busy" && busyWhole.headers.get("retry-after") === "30");
check("acme's live captions have a limit of their own", busy.json?.error !== "tenant_transcribe_busy", JSON.stringify(busy));
const gWhole = await fetch(`${B}/transcribe`, { method: "POST", headers: { "x-bot-secret": GLOBEX, "content-type": "audio/flac", "content-length": "1" }, body: "x" });
const gBody = await gWhole.json().catch(() => null);
check("globex is not held to acme's transcriptions", gBody?.error !== "tenant_transcribe_busy", `${gWhole.status} ${JSON.stringify(gBody)}`);
held.destroy();
await new Promise((r) => setTimeout(r, 1000));
const freed = await fetch(`${B}/transcribe`, { method: "POST", headers: { "x-bot-secret": ACME, "content-type": "audio/flac", "content-length": "1" }, body: "x" });
const freedBody = await freed.json().catch(() => null);
check("acme's transcription slot frees when its request ends", freedBody?.error !== "tenant_transcribe_busy", `${freed.status} ${JSON.stringify(freedBody)}`);

for (const p of procs) p.kill();
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
