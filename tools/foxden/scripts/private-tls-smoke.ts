/** Real private-CA TLS handshake, without changing the machine's trust store.
 * bun scripts/private-tls-smoke.ts /path/to/caddy
 * Synthetic loopback backend only; this is not product or SSO acceptance. */
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { ingressCaddyfile } from "../src/commands/init/ingress.ts";

const binary = Bun.argv[2];
if (!binary) throw new Error("Pass a Caddy binary path.");
const dir = await mkdtemp(join(tmpdir(), "foxden-private-tls-"));
const backend = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("private-lan-fixture") });
const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
const port = probe.port!;
await probe.stop(true);
let server: ReturnType<typeof Bun.spawn> | undefined;
async function run(argv: string[]) {
  const process = Bun.spawn(argv, { stdout: "pipe", stderr: "pipe" });
  const [code, stdout, stderr] = await Promise.all([process.exited, new Response(process.stdout).text(), new Response(process.stderr).text()]);
  return { code, stdout, stderr };
}
try {
  const path = join(dir, "Caddyfile");
  await Bun.write(path, ingressCaddyfile([{ host: "admin.lan.example.test", upstreamPort: backend.port! }], "", "internal"));
  const adapted = await run([binary, "adapt", "--config", path, "--adapter", "caddyfile"]);
  assert.equal(adapted.code, 0, adapted.stderr);
  const config = JSON.parse(adapted.stdout);
  config.admin = { disabled: true };
  config.storage = { module: "file_system", root: join(dir, "data") };
  // Never add this disposable CA to the operator's trust store.
  config.apps.pki = { certificate_authorities: { local: { install_trust: false } } };
  for (const listener of Object.values(config.apps.http.servers) as any[]) {
    listener.listen = [`127.0.0.1:${port}`];
    listener.automatic_https = { disable_redirects: true };
  }
  const runtime = join(dir, "caddy.json");
  await Bun.write(runtime, JSON.stringify(config));
  server = Bun.spawn([binary, "run", "--config", runtime], { stdout: "ignore", stderr: "ignore" });
  const curl = ["curl", "--silent", "--show-error", "--noproxy", "*", "--max-time", "2", "--resolve", `admin.lan.example.test:${port}:127.0.0.1`, `https://admin.lan.example.test:${port}/`];
  let denied = 0;
  for (let i = 0; i < 60; i++) {
    const result = await run(curl);
    denied = result.code;
    if (denied === 60) break;
    await Bun.sleep(100);
  }
  assert.equal(denied, 60, "a client without the private CA must reject the certificate");
  const root = join(dir, "data/pki/authorities/local/root.crt");
  assert.match(await readFile(root, "utf8"), /BEGIN CERTIFICATE/);
  const trusted = await run([...curl, "--cacert", root]);
  assert.equal(trusted.code, 0, trusted.stderr);
  assert.equal(trusted.stdout, "private-lan-fixture");
  console.log("PASS private TLS: untrusted client refused; explicit CA trust validates hostname and reaches loopback backend. No system trust change.");
} finally {
  if (server) { server.kill(); await server.exited; }
  await backend.stop(true);
  await rm(dir, { recursive: true, force: true });
}
