/**
 * The editors' side of scripts/rollback-drill.sh: three browsers (the real provider, a fake
 * IndexedDB each) typing on one page the whole time, while the updater applies each build in
 * DRILL_TAGS, every one of which must fail and roll back. Exits non-zero on any failed check.
 */
import { spawn } from "node:child_process";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { closeDb, getDb } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";
import { allSaved, client, duplicateStructs, holds, paragraphs, sleep, storedDoc, type, until, type TestClient } from "@/lib/test/collab";
import { seedDocPage } from "@/lib/test/factories";

const { DRILL_COLLAB_URL, DRILL_PROJECT, DRILL_STACK, DRILL_SECRET, DRILL_OLD, DRILL_TAGS, DATABASE_URL } = process.env as Record<string, string>;
const APP_ID = "library-updater";
const HEALTH = DRILL_COLLAB_URL.replace("ws://", "http://").replace("/collab", "/health");
let failed = 0;
function check(what: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}: ${what}${detail ? ` (${detail})` : ""}`);
  if (!ok) failed++;
}

function compose(args: string[], input?: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", ["compose", "-p", DRILL_PROJECT, ...args], { cwd: DRILL_STACK, stdio: ["pipe", "pipe", "inherit"] });
    const out: Buffer[] = [];
    child.stdout.on("data", (d: Buffer) => out.push(d));
    child.on("exit", (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`docker compose ${args.join(" ")}: ${code}`))));
    child.stdin.end(input);
  });
}

// pg-e2e.sh's apply(): signs and posts /apply from inside the sidecar, then waits for a terminal state.
const APPLY = `
  body="{\\"tag\\":\\"$TAG\\"}"
  ts=$(( $(date +%s) * 1000 ))
  sig="sha256=$(printf "%s" "$ts.$APP_ID./apply.$body" | openssl dgst -sha256 -hmac "$SECRET" | sed "s/^.* //")"
  printf "%s" "$body" > /tmp/body
  wget -qO- --header "x-codefox-timestamp: $ts" --header "x-codefox-signature: $sig" \\
    --header "content-type: application/json" --post-file /tmp/body http://127.0.0.1:9010/cgi-bin/apply >/dev/null
  n=0
  while [ $n -lt 150 ]; do
    j=$(wget -qO- --header "x-$APP_ID-secret: $SECRET" http://127.0.0.1:9010/cgi-bin/status)
    case "$j" in *"\\"state\\":\\"succeeded\\""*|*"\\"state\\":\\"rolled-back\\""*|*"\\"state\\":\\"rollback-failed\\""*|*"\\"state\\":\\"failed\\""*) echo "$j"; exit 0 ;; esac
    n=$((n+1)); sleep 2
  done
  echo "$j"`;

async function main(): Promise<void> {
  const s = await seedDocPage();
  const team: TestClient[] = [client(DRILL_COLLAB_URL, s), client(DRILL_COLLAB_URL, s), client(DRILL_COLLAB_URL, s)];
  await allSaved(team, 60_000);

  const typed: string[] = [];
  let typing = true;
  const typists = team.map(async (c, i) => {
    for (let k = 0; typing; k++) {
      typed.push(`c${i}-${k}`);
      type(c.provider.doc, `c${i}-${k}`);
      await sleep(10 + Math.random() * 40);
    }
  });
  const statuses = team.map(() => new Set<string>());
  team.forEach((c, i) => c.provider.subscribe(() => statuses[i]!.add(c.provider.snapshot.status)));

  for (const tag of DRILL_TAGS.split(" ")) {
    await sleep(3000);
    console.log(`== apply ${tag}`);
    const applying = compose(["exec", "-T", "-e", `TAG=${tag}`, "-e", `SECRET=${DRILL_SECRET}`, "-e", `APP_ID=${APP_ID}`, "updater", "sh", "-c", APPLY]);
    // Which builds' collab served editors while the update ran: it accepts editors only while healthy.
    const served = new Set<string>();
    let watching = true;
    const watcher = (async () => {
      while (watching) {
        try {
          const res = await fetch(HEALTH, { signal: AbortSignal.timeout(1000) });
          if (res.ok) served.add(((await res.json()) as { version: string }).version);
        } catch {}
        await sleep(200);
      }
    })();
    // Collab drains when the updater stops it: from the moment no editor is connected, nothing more
    // is acknowledged until a build serves again, and the failing one never does.
    await until(() => team.every((c) => !["saved", "saving"].includes(c.provider.snapshot.status)), 120_000, "collab to stop");
    const ackedAtStop = team.map((c) => c.net.ledger.acked.length);
    const journal = (await applying).toString();
    watching = false;
    await watcher;
    console.log(journal.trim());
    check(`${tag}: the update rolled back`, journal.includes('"state":"rolled-back"'));
    check(`${tag}: the failing build's collab never served an editor, so it acknowledged nothing`, !served.has(tag), `served: ${[...served].join(", ") || "none"}`);

    // The updater's own pre-update snapshot, restored into a scratch database beside the real one.
    const newest = (await compose(["exec", "-T", "updater", "sh", "-c", "ls -1t /var/lib/updater/pre-update-*.pgdump | head -1"])).toString().trim();
    const dump = await compose(["exec", "-T", "updater", "cat", newest]);
    await compose(["exec", "-T", "db", "sh", "-c", "dropdb --if-exists -U library drill_snapshot && createdb -U library drill_snapshot"]);
    await compose(["exec", "-T", "db", "pg_restore", "-U", "library", "-d", "drill_snapshot", "--exit-on-error"], dump);
    const url = new URL(DATABASE_URL);
    url.pathname = "/drill_snapshot";
    const pool = postgres(url.toString(), { max: 1, onnotice: () => {} });
    const snapshot = await storedDoc(s.pageId, drizzle(pool, { schema }));
    await pool.end();
    const missing = team.flatMap((c, i) => c.net.ledger.acked.slice(0, ackedAtStop[i]).filter((u) => !holds(snapshot, u)));
    check(`${tag}: every edit acknowledged before collab stopped is in the updater's snapshot`, missing.length === 0, `${ackedAtStop.reduce((a, b) => a + b, 0)} acknowledged, ${missing.length} missing`);

    await allSaved(team, 120_000);
    const damage = await getDb().execute(sql`SELECT to_regclass('drill_new_build_was_here') AS t`);
    check(`${tag}: the failed build's migration is gone`, (damage as unknown as Array<{ t: unknown }>)[0]?.t === null);
  }

  await sleep(2000);
  typing = false;
  await Promise.all(typists);
  await allSaved(team, 120_000);
  await until(() => team.every((c) => paragraphs(c.provider.doc).length === typed.length), 30_000, "every edit on every client");
  const stored = await storedDoc(s.pageId);
  const acked = team.flatMap((c) => c.net.ledger.acked);
  const kept = paragraphs(stored);
  check("every edit typed is in the stored doc exactly once", kept.slice().sort().join("\n") === typed.slice().sort().join("\n"), `${typed.length} typed, ${kept.length} stored`);
  check("every acknowledged update is in the stored doc", acked.every((u) => holds(stored, u)), `${acked.length} acknowledged`);
  check("every editor converged on the stored doc", team.every((c) => paragraphs(c.provider.doc).join("\n") === kept.join("\n")));
  check("no struct is stored twice", (await duplicateStructs(s.pageId)) === 0);
  check("every editor was told it was updating", statuses.every((set) => set.has("updating")));
  check("the old build serves", (await (await fetch(HEALTH)).text()).includes(DRILL_OLD));

  for (const c of team) c.provider.destroy();
  await closeDb();
  console.log(`== ${failed === 0 ? "drill passed" : `${failed} check(s) failed`}`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
