#!/usr/bin/env bash
# The security gate for tools/foxden and the stacks it installs.
#
# Eleven assertions. The first eight each guard a finding from the 2026-09-02,
# 2026-09-04, 2026-09-05 and 2026-09-06 audits that would otherwise silently come back. This is not a linter and not a scanner:
# every check here is a specific regression that has already happened once, or
# was one commit away from happening. The ninth holds `foxden cloud` (2026-10-02)
# to the same rules from its first commit: it downloads a binary and handles a
# cloud account's credentials, the two things those audits found hardest to keep.
# The tenth holds its free address to them: text from the network becomes a
# command on a box, and a credential is minted that only this machine keeps.
# The eleventh holds the control service (2026-11-12): the one file that may
# listen, and the service's refusals, run against a stranger and a hostile child.
#
# Run by scripts/check.sh (so it is part of the local gate and of
# foxden-verify.yml), and standalone while working on any of the eleven.
set -uo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd ../.. && pwd)"

fails=0
fail() { echo "  FAIL: $*"; fails=$((fails + 1)); }
pass() { echo "  ok: $*"; }

# Drops `grep -rn` hits whose CODE (after the file:line: prefix) is a comment.
# Not a regex on the whole line: `https://` contains `//`, so a naive
# "line contains a comment marker" filter silently swallows every real hit:
# which it did, in the first cut of this file.
code_hits() {
  awk -F: '{ line = $0; sub(/^[^:]*:[0-9]+:/, "", line); sub(/^[ \t]+/, "", line);
             if (line !~ /^(\*|\/\/|#|\/\*)/) print }'
}

# ---------------------------------------------------------------------------
# 1. Nothing executable is fetched at install time.
#
# `init` used to curl compose files and shell scripts out of the repository and
# then chmod +x and root-cron them: unsigned code, fetched over the network,
# run as root, from a private repo the fetch could not even authenticate to.
# The files are embedded in the signed binary now (src/stack/files.ts). This
# check exists so the pattern cannot drift back in one convenient commit.
# ---------------------------------------------------------------------------
echo "== 1. no fetch-then-execute in the install path"
if grep -rn "raw.githubusercontent" src/ | code_hits | grep -q .; then
  fail "src/ fetches from raw.githubusercontent — stack files must come from src/stack/files.ts"
else
  pass "no raw.githubusercontent fetch in src/"
fi
# `curl … -o <path>` inside the init plan is the specific shape that used to
# stage executables. The Docker apt key (curl to stdout, piped to gpg) is fine
# and deliberately not matched.
if grep -n '"curl"' src/commands/init/plan.ts | grep -q '\-o'; then
  fail "src/commands/init/plan.ts curls a file to disk — staged files are embedded, not downloaded"
else
  pass "init stages nothing over the network"
fi

# ---------------------------------------------------------------------------
# 2. The binary carries no credential.
#
# It is a plaintext JS bundle: `strings` recovers the source, so the whole
# safety of shipping it rests on there being nothing secret inside. That is an
# assertion, not a hope, so it is checked on every build.
# ---------------------------------------------------------------------------
echo "== 2. no credential-shaped strings in the built binary"
BIN="$(mktemp -d)/foxden-check"
if bun build --compile --splitting --bytecode --format=esm --target=bun-linux-x64 src/main.ts --outfile "$BIN" >/dev/null 2>&1; then
  # GitHub PATs, OpenAI/Anthropic keys, AWS access key ids, PEM private keys.
  if strings -n 8 "$BIN" | grep -Eq 'gh[pousr]_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----'; then
    fail "the compiled binary contains a credential-shaped string"
  else
    pass "no credential-shaped strings in the binary"
  fi
  rm -rf "$(dirname "$BIN")"
else
  fail "could not compile the binary to scan it"
fi

# ---------------------------------------------------------------------------
# 3. No unpinned image in anything we ship to a customer box.
#
# A tag is a mutable pointer somebody else controls; `hwdsl2/whisper-server:latest`
# was a third-party image from an individual's account running on customer
# boxes. Our OWN images are exempt: they are interpolated as ${TAG}, resolved
# per release, and pinning them here would freeze every install to one commit.
# ---------------------------------------------------------------------------
# Scope: the compose files `foxden init` actually stages onto a customer box
# (src/stack/files.ts embeds exactly these). A dev-only compose in another
# product is somebody else's call and not this gate's business.
echo "== 3. third-party images in SHIPPED stacks are pinned by digest"
SHIPPED="
products/arctic/docker-compose.yml
products/arctic/docker-compose.single-bot.yml
products/arctic/docker-compose.fleet-8.yml
products/crm/docker-compose.deploy.yml
products/pampas/docker-compose.deploy.yml
products/admin/apps/auth/docker-compose.deploy.yml
"
unpinned=0
for rel in $SHIPPED; do
  file="$REPO_ROOT/$rel"
  [ -f "$file" ] || continue
  while IFS= read -r ref; do
    case "$ref" in
      *'${'*|*'@sha256:'*) continue ;;   # ours (resolved per release), or pinned
      "") continue ;;
      *) echo "     ${rel}: ${ref}"; unpinned=$((unpinned + 1)) ;;
    esac
  done < <(grep -E '^[[:space:]]*image:[[:space:]]' "$file" | sed -E 's/.*image:[[:space:]]+//' | awk '{print $1}')
done
if [ "$unpinned" -gt 0 ]; then
  fail "${unpinned} image reference(s) above are not pinned by digest"
else
  pass "every third-party image is pinned by digest"
fi
# The same rule for the images src/ itself names: the compose text `init`
# GENERATES (a quoted `image:` line) and any image a command hands to
# `docker run`. Both used to say `caddy:2-alpine`: the Basic-Auth step piped
# the operator's password into whatever that tag pointed at, and the shared
# ingress put it on 80/443 (SB1.1). `${…}` is exempt as above: it is
# resolved from a constant (src/stack/images.ts) or per release: and the
# generated compose is then RUN below, so an interpolation that resolves to
# a tag is caught where the bytes are, not where they are spelled.
# A string literal's opening quote (", ' or a backtick) before `image:`, so
# support-bundle's `image: string;` (a TypeScript field) is not a hit.
QUOTE=$'[\'"`]'
src_unpinned=0
while IFS= read -r hit; do
  ref="$(printf '%s' "$hit" | sed -E "s/.*${QUOTE}[[:space:]]*image:[[:space:]]+//; s/${QUOTE}.*//; s/,.*//" | awk '{print $1}')"
  case "$ref" in
    *'${'*|*'@sha256:'*|"") continue ;;
    *) echo "     $hit"; src_unpinned=$((src_unpinned + 1)) ;;
  esac
done < <(grep -rnE "${QUOTE}[[:space:]]*image:[[:space:]]+[^[:space:]]" src/ | code_hits)
# `"docker", "run"` argv: every string literal on the line shaped like
# `name:tag` (or `registry/name:tag`) is an image by mutable tag. Flags
# (`--rm`) and words (`caddy`, `hash-password`) do not carry a colon.
while IFS= read -r hit; do
  for lit in $(printf '%s' "$hit" | grep -oE '"[a-z0-9][A-Za-z0-9._/-]*:[A-Za-z0-9._-]+"' | tr -d '"'); do
    case "$lit" in
      *'@sha256:'*) continue ;;
      *) echo "     $hit"; src_unpinned=$((src_unpinned + 1)) ;;
    esac
  done
done < <(grep -rn '"docker", "run"' src/ | code_hits)
if [ "$src_unpinned" -gt 0 ]; then
  fail "${src_unpinned} image reference(s) in src/ above are by tag — pin them through src/stack/images.ts"
else
  pass "no image in src/ is named by tag"
fi
if bun -e '
import { ingressComposeYaml } from "./src/commands/init/plan.ts";
import { CADDY_IMAGE } from "./src/stack/images.ts";
const bad = (what) => { console.error("     " + what); process.exit(1); };
if (!/^caddy@sha256:[0-9a-f]{64}$/.test(CADDY_IMAGE)) bad("CADDY_IMAGE is not a digest: " + CADDY_IMAGE);
for (const line of ingressComposeYaml().split("\n")) {
  const m = line.match(/^\s*image:\s+(\S+)/);
  if (m && !m[1].includes("@sha256:")) bad("the generated ingress compose names an image by tag: " + m[1]);
}
' 2>&1; then
  pass "the generated ingress compose pins its image by digest"
else
  fail "the generated ingress compose, or CADDY_IMAGE, names an image by tag"
fi

# ---------------------------------------------------------------------------
# 4. No secret travels in argv.
#
# A header or a password in argv is readable by every local user in the box's
# process list for the life of the call. The house rule is stdin: a curl
# config file (`curl -K -`), `--password-stdin`, or the runner's `stdin` option.
# ---------------------------------------------------------------------------
echo "== 4. no secret in argv"
# `-H`/`--header` next to a bearer token is the argv shape. `foxden mcp` no
# longer carries one at all: since 9 Nov 2026 it connects only the codefox
# gateway, which signs in through the browser, so mcp.ts is not an exception.
if grep -rn -- '"-H"' src/ | grep -q .; then
  fail "an argv carries -H — a header in argv is a secret in the process list; use a curl config on stdin"
else
  pass "no -H headers in any argv"
fi
# cloud/hetzner.ts is the control plane's one call site onto Hetzner (issue #733): the
# token comes from HCLOUD_TOKEN, travels in a fetch header, and never reaches argv.
# cloud/hosted.ts reads the renewal secret from stdin into a root-only header
# file. Its curl argv names that file, never the secret. hosted.test.ts checks
# both the stdin boundary and file permissions before the header is written.
if grep -rn 'Authorization: Bearer' src/ | code_hits | grep -v 'self-update.ts\|issuer.ts\|cloud/hetzner.ts\|cloud/hosted.ts' | grep -q .; then
  fail "a bearer token appears outside the reviewed call sites"
else
  pass "bearer tokens only in the reviewed call sites"
fi
if grep -rn '"docker", "login"' -A 6 src/ | grep -q '"--password"'; then
  fail "docker login is passing a password in argv — use --password-stdin"
else
  pass "docker login uses --password-stdin"
fi

# ---------------------------------------------------------------------------
# 5. No secret in argv, part two: the REMOTE argv.
#
# Check 4 greps for header-shaped argv, which is why it could not see the
# highest-severity finding of the 2026-09-04 audit (05-safety-secrets §3,
# 17-red-team F2, 13-hostile-sre F1): `SshRunner` used to materialise
# `RunOptions.env` into the remote command string as `env K=V …`. Every value
# it carried: the updater shared secret, the HMAC signature, was then a word
# in a command that appears in `ps` on the CUSTOMER's box and, because sudo
# logs what it is asked to run, permanently in `/var/log/auth.log`.
#
# A grep cannot see that either: the leak is a property of a returned string,
# not of a spelling. So this check RUNS the two pure functions and looks for
# the value. It fails on the code as it stood before the fix.
# ---------------------------------------------------------------------------
echo "== 5. no secret in the REMOTE argv (env must not reach the command line)"
if bun -e '
import { remoteCommand, remoteStdin, sshArgv, SshRunner } from "./src/adapters/ssh-runner.ts";
const S = "SENTINEL-4c1f9b7e2a";
const env = { ARCTIC_UPDATER_SECRET: S };
const bad = (what) => { console.error("     " + what); process.exit(1); };

// The command string ssh carries, and the local argv that carries it.
const cmd = remoteCommand(["docker", "exec", "-i", "c", "true"], { env, sudo: true });
if (cmd.includes(S)) bad("remoteCommand put the value of ARCTIC_UPDATER_SECRET in the remote command string");
if (sshArgv({ destination: "deploy@h" }, cmd).join(" ").includes(S)) bad("sshArgv carries the value");
if (!(remoteStdin({ env }) ?? "").includes(S)) bad("remoteStdin does not carry the value either — it has to go somewhere");

// End to end, through the class a command actually holds.
const calls = [];
const local = { async run(argv, opts = {}) { calls.push(argv); return { code: 0, stdout: "0\n", stderr: "" }; } };
await new SshRunner({ destination: "root@h" }, local).run(["true"], { env });
for (const argv of calls) if (argv.join(" ").includes(S)) bad("SshRunner.run put the value in the ssh argv");

// The inherited-stdio path has no pipe to use, so it must REFUSE a secret.
try {
  await new SshRunner({ destination: "root@h" }, local).inheritArgv(["true"], env);
  bad("inheritArgv accepted a secret-shaped variable name instead of refusing it");
} catch (e) { if (!String(e.message).includes("refusing to put")) bad("inheritArgv threw for the wrong reason: " + e.message); }
' 2>&1; then
  pass "no env value reaches a remote command line or ssh argv"
else
  fail "an env value reaches the remote command line — it lands in the customer's ps and sudo log"
fi

# ---------------------------------------------------------------------------
# 6. Only the reviewed files may spawn a process directly.
#
# AGENTS.md's rule is that every side effect crosses `CommandRunner` or
# `FsPort` as an argv array, and that "a stray `Bun.spawn` in a command is a
# review stopper". Until now that rule had no automation at all: the audit
# found THREE command-level spawn sites where AGENTS.md documented one, which
# is what an unenforced rule looks like after a year (audit 07, 7.31 / 6.1).
#
# Each file below is inherited-stdio: a live `docker logs -f` tail, the
# backup/restore scripts whose own progress has to reach the operator as it
# happens, and `config edit`'s $EDITOR, which draws a full screen and reads raw
# keys: none of which a piped runner can do. `restore` is no longer among them:
# it spawns its two scripts through backup.ts's `realSpawnInherit`, so the grant
# is one site for both commands. All four still pass argv as an ARRAY, never a
# shell string. A fifth file is a failing build, and the fix is a port, not an
# addition to this list; each addition to it has cost a review of exactly why
# the port cannot express the case.
# ---------------------------------------------------------------------------
echo "== 6. Bun.spawn only in the files reviewed for it"
ALLOWED_SPAWN="src/adapters/local-runner.ts src/adapters/editor.ts src/commands/logs.ts src/commands/backup.ts"
# BSD grep retains a trailing slash as src// in recursive filenames.
spawn_files="$(grep -rln 'Bun\.spawn(' src | sort)"
unexpected=0
for f in $spawn_files; do
  case " $ALLOWED_SPAWN " in
    *" $f "*) continue ;;
    *) echo "     $f"; unexpected=$((unexpected + 1)) ;;
  esac
done
missing=0
for f in $ALLOWED_SPAWN; do
  if ! echo "$spawn_files" | grep -qx "$f"; then
    echo "     $f no longer spawns — drop it from ALLOWED_SPAWN in this file"
    missing=$((missing + 1))
  fi
done
if [ "$unexpected" -gt 0 ]; then
  fail "${unexpected} file(s) above call Bun.spawn outside the reviewed set — route the side effect through CommandRunner"
elif [ "$missing" -gt 0 ]; then
  fail "the allowlist names ${missing} file(s) that no longer spawn — a stale allowlist grants permission nobody asked for"
else
  pass "Bun.spawn appears only in the four reviewed files"
fi
# The shape rule the four share: argv is an array. A spawn handed a string is
# a shell, and a shell is an injection.
if grep -rn 'Bun\.spawn(`\|Bun\.spawn("' src/ | code_hits | grep -q .; then
  fail "a Bun.spawn is handed a string — argv must be an array, never a shell string"
else
  pass "every Bun.spawn is handed an argv array"
fi
# The OTHER ways to spawn. `Bun.$` is a shell by definition (a template
# literal IS the command line), `spawnSync` and `node:child_process` are
# the Node spellings of the same side effect: none of them crosses the
# runner, and a grep that only knew `Bun.spawn(` granted all three (SB1.12).
# Same allowlist: the reviewed files, and nowhere else.
other_spawn=0
while IFS= read -r hit; do
  f="${hit%%:*}"
  case " $ALLOWED_SPAWN " in
    *" $f "*) continue ;;
    *) echo "     $hit"; other_spawn=$((other_spawn + 1)) ;;
  esac
done < <(grep -rnE 'Bun\.\$|spawnSync\(|node:child_process' src/ | code_hits)
if [ "$other_spawn" -gt 0 ]; then
  fail "${other_spawn} line(s) above spawn through Bun.\$, spawnSync or node:child_process outside the reviewed set"
else
  pass "no Bun.\$, spawnSync or node:child_process outside the reviewed files"
fi

# ---------------------------------------------------------------------------
# 7. No argv is ever derived from a `CheckResult.fix` string.
#
# A doctor row's `fix` is prose that quotes the box back: a domain, an env
# key, a docs URL. The fix-it loop (plan §5, src/commands/fixit.ts) runs a
# SEPARATE field, `fixCommand.argv`, a literal array written in the check.
# The day somebody "saves a field" by splitting the prose instead, every
# check's `fix` becomes a shell line composed from the customer's `.env`.
# A grep pins the shape; a run pins the behaviour, with the exact plant the
# plan names: a `fix` reading `rm -rf / # $(id)` must yield nothing to run,
# and a `fixCommand` whose first word is not a command must be refused.
# ---------------------------------------------------------------------------
echo "== 7. no argv derived from a fix string"
# (a) `.fix` is never split, matched or rewritten: those are the three ways
#     prose becomes words: and the bare word `fix` never shares a line with
#     a `run(` call or an `argv`. Showing it in a template is fine (that is
#     its job); `fixCommand` is the sanctioned field and does not match
#     `\bfix\b`.
# The field access and the method need only share a line: `(r.fix ?? "")
# .split(" ")` is the same leak as `r.fix.split(" ")`, and a tighter regex
# missed it. `.fix` (the field), not the bare word: card.ts keeps a local
# list called `fix` that it trims for display, which is not this leak.
if grep -rn '\.fix\b' src/ | code_hits | grep -E '\.(split|match|matchAll|replace|replaceAll)\s*\(' | grep -q .; then
  grep -rn '\.fix\b' src/ | code_hits | grep -E '\.(split|match|matchAll|replace|replaceAll)\s*\(' | sed 's/^/     /'
  fail "a CheckResult.fix is split or rewritten — prose is shown, never parsed; the loop runs fixCommand.argv"
else
  pass "no .fix is split, matched or rewritten"
fi
if grep -rn '\bfix\b' src/ | code_hits | grep -E '\brun\s*\(|\bargv\b' | grep -q .; then
  grep -rn '\bfix\b' src/ | code_hits | grep -E '\brun\s*\(|\bargv\b' | sed 's/^/     /'
  fail "a fix string shares a line with a run() call or an argv — only fixCommand.argv may be dispatched"
else
  pass "no fix string reaches a run() call or an argv"
fi
# (b) the dispatcher AND the loop, run against the plant. The grep in (a)
#     sees `r.fix.split(" ")` and not `const w = r.fix; w.split(" ")`, so the
#     property is asserted where it lives: `fixLoop` is driven with a
#     CheckResult whose `fix` is the plant and whose `fixCommand.argv` is a
#     known literal, and `run` must receive exactly that literal: never a
#     word of the prose. The tail refusals (`--host`, `--identity`) and the
#     cached-id gate (`--host` as an id) are pinned in the same run.
if bun -e '
import { dispatchFix, runnableFixes } from "./src/commands/fixit.ts";
import { fixLoop } from "./src/commands/menu.ts";
import { resolveCapabilities } from "./src/term/capabilities.ts";
const bad = (what) => { console.error("     " + what); process.exit(1); };
const planted = { id: "planted", status: "fail", observed: "x", fix: "rm -rf / # $(id)" };
if (runnableFixes([planted]).length !== 0) bad("a row with prose and no fixCommand was offered as runnable");
let ran = false;
const run = async () => { ran = true; return 0; };
const names = new Set(["doctor", "mcp"]);
const r1 = await dispatchFix({ argv: ["rm", "-rf", "/"] }, names, run);
if (r1.ok || ran) bad("dispatchFix accepted an argv[0] that is not a foxden command");
const r2 = await dispatchFix({ argv: ["mcp", "install\n--all"] }, names, run);
if (r2.ok || ran) bad("dispatchFix accepted an argv element carrying a line break");
const r3 = await dispatchFix({ argv: [] }, names, run);
if (r3.ok || ran) bad("dispatchFix accepted an empty argv");
for (const tail of [["--host", "evil"], ["--host=evil"], ["--identity", "/k"], ["--identity=/k"]]) {
  const r = await dispatchFix({ argv: ["mcp", ...tail] }, names, run);
  if (r.ok || ran) bad("dispatchFix accepted a tail that retargets the box: " + tail.join(" "));
}

// The loop, end to end: the plant in `fix`, a literal in `fixCommand`.
const caps = resolveCapabilities({ argv: ["--no-anim"], env: {}, isTTY: true });
const LITERAL = ["mcp", "install", "--all"];
const row = { ...planted, fixCommand: { argv: LITERAL, idempotent: true } };
const runs = [];
await fixLoop(caps, {
  ids: ["planted", "--host", "evil.example"],
  commandNames: names,
  write: () => {},
  motion: false,
  select: async () => "planted",
  run: async (name, args, emit) => { runs.push([name, ...args]); if (emit) emit({ ok: true, checks: [row] }); return 0; },
});
const fixRun = runs.find((r) => r[0] === "mcp");
if (!fixRun) bad("fixLoop never dispatched the fixCommand");
if (JSON.stringify(fixRun) !== JSON.stringify(LITERAL)) bad("fixLoop dispatched " + JSON.stringify(fixRun) + " — not fixCommand.argv verbatim");
for (const r of runs) for (const word of r) {
  if (/rm|-rf|\$\(id\)|#/.test(word)) bad("a word of the prose fix reached run(): " + JSON.stringify(r));
  if (word === "--host" || word === "evil.example") bad("a cached id that is not a check id reached run(): " + JSON.stringify(r));
}
const doctorRuns = runs.filter((r) => r[0] === "doctor" && r.includes("--json"));
if (doctorRuns.length !== 1) bad("fixLoop asked doctor " + doctorRuns.length + " times for its document; once is the contract");
' 2>&1; then
  pass "the dispatcher refuses the planted fix and every non-command argv; the loop runs fixCommand.argv verbatim"
else
  fail "the fix-it dispatcher or loop ran, or offered, something it must refuse"
fi

# ---------------------------------------------------------------------------
# 8. The last-verdict cache is written private, and the host never names it.
#
# `~/.config/foxden/last/<slug>/<command>.json` (src/last-verdict.ts) is the
# one file the UX plan adds under the config home. Its security review set
# three rules (plan §3.2); two are pinned here: one by grep, one by running
# the code. A `writeFile` with no mode is 0644 under a normal umask: exactly
# how `~/.config/foxden` itself used to be created: and a path built from
# `${host}` is a path another account's `connection.json` chooses:
# `deploy@../../x` walks out of the cache directory in one step. The slug
# encoder is the only way a host reaches a path, and the mode is stated at
# every write.
# ---------------------------------------------------------------------------
echo "== 8. the last-verdict cache: explicit modes, slugged hosts"
# (a) every write in src/last-verdict.ts states the private mode: `0o600` on
#     each writeFile / writeFileAtomic, `0o700` on each mkdir. Literal, not
#     "some 0o…": a `0o644` is a mode too, and the old grep took it. Nor is
#     the line filtered by what it mentions: the file IS the cache, so every
#     write in it is a write to the cache.
LV=src/last-verdict.ts
writes="$(grep -n 'writeFile\(Atomic\)\?(' "$LV" | code_hits)"
if [ -z "$writes" ]; then
  fail "$LV has no writeFile at all — the cache writer moved; point this check at it"
elif echo "$writes" | grep -v '0o600' | grep -q .; then
  echo "$writes" | grep -v '0o600' | sed 's/^/     /'
  fail "a write in $LV is not 0o600 — the cache is written like credentials.json"
else
  pass "every write in $LV is 0o600"
fi
mkdirs="$(grep -n '\.mkdir(' "$LV" | code_hits)"
if [ -z "$mkdirs" ]; then
  fail "$LV has no mkdir — the cache directory must be created 0o700"
elif echo "$mkdirs" | grep -v '0o700' | grep -q .; then
  echo "$mkdirs" | grep -v '0o700' | sed 's/^/     /'
  fail "a mkdir in $LV is not 0o700"
else
  pass "every mkdir in $LV is 0o700"
fi
# (b) the host never chooses a path: RUN the path builder with the plant the
#     plan names and a normal host, rather than grep for three spellings of
#     `${host}`: a fourth spelling, or an alias, passes a grep and walks out
#     of the cache directory all the same.
if bun -e '
import { lastVerdictPath } from "./src/last-verdict.ts";
const bad = (what) => { console.error("     " + what); process.exit(1); };
const env = { HOME: "/h" };
for (const host of ["deploy@../../x", "../etc", "..", ".", "", "deploy@x/.."]) {
  if (lastVerdictPath(env, host, "doctor") !== null) bad("lastVerdictPath accepted a host that names a path: " + JSON.stringify(host));
}
// A separator or a NUL is percent-encoded, so the host is still ONE component.
for (const host of ["deploy@vps:2222", "deploy@203.0.113.7", "box.example", "a/b", "a\\b", "x\0y", null]) {
  const p = lastVerdictPath(env, host, "doctor");
  if (p === null) bad("lastVerdictPath refused a normal host: " + JSON.stringify(host));
  if (p.includes("..") || !p.startsWith("/h/.config/foxden/last/") || p.split("/").length !== 7) bad("the path for " + JSON.stringify(host) + " is not one component under last/: " + p);
}
' 2>&1; then
  pass "a host that names a path is refused; a normal host is one component under last/"
else
  fail "the last-verdict path builder lets a host choose a path"
fi

# ---------------------------------------------------------------------------
# 9. `foxden cloud`: a pinned Terraform, private files, no credential in argv.
#
# `foxden cloud` downloads and runs a binary on the operator's machine, writes
# a cloud account's credentials and a server's SSH host key to disk, and hands
# those credentials to Terraform. Three properties, each run rather than
# grepped: an archive that does not match the SHA-256 compiled into foxden is
# refused before anything executable exists; every write under src/cloud's
# operator-side files states a private mode; and a credential reaches
# Terraform's environment, never its argv or a line shown to a person.
# ---------------------------------------------------------------------------
echo "== 9. foxden cloud: pinned Terraform, private files, credentials in env only"
CLOUD_FILES="src/cloud/credentials.ts src/cloud/workspace.ts src/cloud/create.ts src/cloud/host-key.ts src/cloud/terraform.ts src/cloud/hosted.ts"
cloud_writes="$(grep -n 'writeFile\(Atomic\)\?(\|writeBytesAtomic(' $CLOUD_FILES | code_hits)"
if echo "$cloud_writes" | grep -v '0o600\|0o700' | grep -q .; then
  echo "$cloud_writes" | grep -v '0o600\|0o700' | sed 's/^/     /'
  fail "a foxden cloud write does not state 0o600 (or 0o700 for the binary)"
else
  pass "every foxden cloud write states a private mode"
fi
if grep -n '\.mkdir(' $CLOUD_FILES | code_hits | grep -v '0o700' | grep -q .; then
  grep -n '\.mkdir(' $CLOUD_FILES | code_hits | grep -v '0o700' | sed 's/^/     /'
  fail "a foxden cloud mkdir is not 0o700"
else
  pass "every foxden cloud mkdir is 0o700"
fi
if bun -e '
import { installTerraform, ownBinaryPath, runStep, TERRAFORM_SHA256 } from "./src/cloud/terraform.ts";
const bad = (what) => { console.error("     " + what); process.exit(1); };
for (const [k, v] of Object.entries(TERRAFORM_SHA256)) if (!/^[0-9a-f]{64}$/.test(v)) bad("TERRAFORM_SHA256." + k + " is not a SHA-256");
// A download that is not the pinned archive: refused, nothing executable written.
const written = [];
const files = new Map();
const fs = {
  async mkdir() {}, async exists(p) { return files.has(p); }, async unlink(p) { files.delete(p); },
  async readBytes(p) { return files.get(p); }, async writeBytesAtomic(p, b) { written.push(p); files.set(p, b); },
  async stat() { return { mode: 0o100700, uid: 0, mtimeMs: 0 }; },
};
const runner = { async run(argv) {
  if (argv[0] === "curl") { files.set(argv[argv.indexOf("--output") + 1], new TextEncoder().encode("PK not the release")); return { code: 0, stdout: "", stderr: "" }; }
  bad("ran " + argv[0] + " after an unverified download"); } };
const caps = { platform: "linux", arch: "x64" };
let refused = false;
try { await installTerraform({ runner, fs, env: {}, caps, cloudDir: "/c" }); } catch (e) { refused = /refusing to run it/.test(String(e.message)); }
if (!refused) bad("installTerraform accepted an archive that does not match the pin");
if (written.includes(ownBinaryPath({ cloudDir: "/c", caps }))) bad("a binary was written before the checksum passed");
// A credential: in the child environment, never in argv, masked in every line shown.
const S = "SENTINEL-cloud-9f2c41ab77";
const calls = [];
const lines = [];
const echo = { async run(argv, opts) { calls.push({ argv, env: opts.env }); opts.onOutput?.("token " + S + "\n", "stdout"); return { code: 1, stdout: "", stderr: "Error: bad token " + S }; } };
const bin = { path: "/usr/bin/tofu", kind: "tofu", version: "1.10.0", source: "PATH" };
let detail = "";
try { await runStep({ runner: echo, cloudDir: "/c", env: {} }, { bin, dir: "/c/servers/x", credentials: { HCLOUD_TOKEN: S }, secretKeys: ["HCLOUD_TOKEN"] }, "plan", (l) => lines.push(l)); } catch (e) { detail = e.detail ?? ""; }
if (calls[0].argv.join(" ").includes(S)) bad("a credential reached the Terraform argv");
if (calls[0].env.HCLOUD_TOKEN !== S) bad("the credential did not reach the Terraform environment");
if (lines.join("\n").includes(S) || detail.includes(S)) bad("a credential reached a line shown to the operator");
' 2>&1; then
  pass "an unpinned archive is refused unwritten; credentials ride in env, masked in output"
else
  fail "foxden cloud ran an unverified binary, or let a credential reach argv or the screen"
fi

# ---------------------------------------------------------------------------
# 10. `foxden cloud`'s free address: the network's challenge never reaches a
#     shell unchecked, and the release secret is never shown.
#
# The claim's challenge: a path and a body, is the service's choice, and it
# becomes a file and a command on the operator's box over ssh, under sudo. A
# path or body out of shape must be refused before the first ssh, not quoted
# and hoped for. The release secret is the name's only owner credential: it is
# kept in the server's record (0600, check 9) and printed nowhere: every
# `--json` document shows the record through `publicServer`. Both are RUN.
# ---------------------------------------------------------------------------
echo "== 10. the free address: a hostile challenge never reaches ssh; the release secret is never shown"
if bun -e '
import { giveAddress } from "./src/cloud/hosted.ts";
import { parseRecord, publicServer } from "./src/cloud/workspace.ts";
const bad = (what) => { console.error("     " + what); process.exit(1); };
const server = { name: "foxden-x", provider: "hetzner", region: "nbg1", type: "cx22", diskGb: 40, products: [], sshKey: "/k", status: "ready",
  ipv4: "203.0.113.7", serverId: "1", hostKeyPublic: null, estimateMonthlyUsd: 5, createdAt: "", updatedAt: "" };
const fs = { async mkdir() {}, async writeFileAtomic() {}, async exists() { return false; } };
const token = "a".repeat(20);
for (const challenge of [
  { path: "/.well-known/foxden-hosted/$(id)" + token, body: token },
  { path: "/.well-known/foxden-hosted/../../etc/cron.d/" + token, body: token },
  { path: "/.well-known/foxden-hosted/" + token, body: "x;reboot;" + token },
  { path: "/.well-known/foxden-hosted/" + token, body: token + String.fromCharCode(10) },
]) {
  const ran = [];
  const runner = { async run(argv) { ran.push(argv); return { code: 0, stdout: "", stderr: "" }; } };
  const fetch = async () => new Response(JSON.stringify({ id: "hn_1", label: "foxden-x-abcd", fqdn: "foxden-x-abcd.hosted.codefox.ai", challenge }), { status: 201 });
  let refused = false;
  try {
    await giveAddress(server, { runner, fs, cloudDir: "/c", fetch, issuer: "https://a.test", resolve: async () => null, now: () => new Date(), sleep: async () => {}, progress: () => {} });
  } catch { refused = true; }
  if (!refused) bad("a hostile challenge was accepted: " + JSON.stringify(challenge));
  if (ran.length > 0) bad("a hostile challenge reached ssh: " + JSON.stringify(challenge));
}
const S = "SENTINEL_release_0123456789abcdef";
const rec = parseRecord(JSON.stringify({ ...server, address: { label: "foxden-x-abcd", fqdn: "foxden-x-abcd.hosted.codefox.ai", ipv4: "203.0.113.7", releaseSecret: S, issuer: "https://a.test", at: "" } }));
if (rec?.address?.releaseSecret !== S) bad("the record does not read its release secret back");
if (JSON.stringify(publicServer(rec)).includes(S)) bad("publicServer shows the release secret");
' 2>&1; then
  pass "a challenge out of shape is refused before any ssh; the shown record carries no release secret"
else
  fail "the free address let the network choose a command on the box, or showed its release secret"
fi

# ---------------------------------------------------------------------------
# 11. The control service: one file listens, a stranger gets nothing, only the
#     fixed list runs, and no value a request carried reaches argv or comes back.
#
# `foxden console on` (2026-11-12) lets Codefox Admin's console change a
# server's settings through a service on the box that runs this binary's own
# commands. That is a second way to run foxden as root, opened to a web app, so
# it is held to the house rules from its first commit, each one RUN:
#
#  (a) Listening is a side effect neither CommandRunner nor FsPort can express
#      (it is not a command that ends, and it is not a file), so it has its own
#      adapter, `src/adapters/control-socket.ts`, as `adapters/editor.ts` is the
#      editor's. That file is the only one that may listen, and it listens on a
#      unix socket: nothing in src/ opens a network port.
#  (b) An unsigned request is refused before a path is even looked at, and
#      nothing runs.
#  (c) A name that is not on the list (restore, init, cloud, self-update, db,
#      logs) is unknown, signed or not, and nothing runs.
#  (d) A key that stays on the box is refused, and nothing runs.
#  (e) A value goes to the child on stdin: it is in no argv, in no job result
#      and in no log line, even when the child prints it back.
#  (f) Where the backups are copied to is typed fields, never an rclone string:
#      the free-text key stays refused, a bucket, path or endpoint that could
#      read as a connection string, a second remote or a flag is refused, and
#      the key pair rides stdin and never comes back.
#  (g) Adding a product runs one fixed `init` line: the only word a request
#      chooses is the product, which must be installable and not installed;
#      the domain and the administrator address are the box's own, on stdin.
# ---------------------------------------------------------------------------
echo "== 11. the control service: one listener, signed requests, a fixed list, no value in argv"
ALLOWED_LISTEN="src/adapters/control-socket.ts"
listen_files="$(grep -rlE 'Bun\.serve\(|Bun\.listen\(|Bun\.udpSocket\(|node:(net|http|https|http2|dgram|tls)' src | sort)"
if [ "$listen_files" != "$ALLOWED_LISTEN" ]; then
  echo "$listen_files" | sed 's/^/     /'
  fail "a file other than $ALLOWED_LISTEN listens (or it no longer does): the socket is one adapter, reviewed once"
else
  pass "only $ALLOWED_LISTEN listens"
fi
if grep -nE 'port:|hostname:' "$ALLOWED_LISTEN" | code_hits | grep -q .; then
  fail "$ALLOWED_LISTEN names a port or a hostname: the control service is a unix socket, never a network listener"
elif ! grep -q 'unix: path' "$ALLOWED_LISTEN"; then
  fail "$ALLOWED_LISTEN no longer listens on a unix socket path"
else
  pass "the listener is a unix socket: no port, no hostname"
fi
if bun -e '
import { sign } from "./src/control/auth.ts";
import { createControlService } from "./src/control/handler.ts";
const bad = (what) => { console.error("     " + what); process.exit(1); };
const KEY = "ab".repeat(32);
const BIN = "/usr/local/bin/foxden";
const S = "SENTINEL-control-7d1e4c90b2";
const files = new Map([
  ["/opt/codefox-crm/.env", "APP_ORIGIN=https://crm.example.com\n"],
  ["/opt/codefox-auth/.env", "APP_ORIGIN=https://admin.example.com\nBOOTSTRAP_ADMIN_EMAIL=owner@example.com\n"],
]);
const fs = { async exists(p) { return files.has(p); }, async readFile(p) { if (!files.has(p)) throw new Error("no " + p); return files.get(p); } };
const ran = [];
const lines = [];
// The child prints back whatever it was handed: the worst case for (e).
const runner = { async run(argv, opts = {}) { ran.push({ argv, stdin: opts.stdin }); return { code: 1, stdout: JSON.stringify({ ok: false, error: "echo " + (opts.stdin ?? "") }) + "\n", stderr: "" }; } };
const now = 1800000000000;
const service = createControlService({ key: KEY, bin: BIN, version: "0", runner, fs, now: () => now, newId: () => "j" + ran.length, log: async (l) => void lines.push(l) });
let n = 0;
const signed = (method, path, body = "") => {
  const time = String(now / 1000), nonce = String(++n).padStart(32, "0");
  return { method, path, body, headers: { "x-foxden-time": time, "x-foxden-nonce": nonce, "x-foxden-signature": sign(KEY, method, path, time, nonce, body) } };
};
const post = (op, params) => signed("POST", "/v1/ops/" + op, JSON.stringify({ params }));

// (b) a stranger: 401 whatever the path, nothing run.
for (const path of ["/v1/info", "/v1/read/status", "/v1/ops/restart", "/nope"]) {
  const res = await service.handle({ method: path.includes("ops") ? "POST" : "GET", path, body: "{}", headers: {} });
  if (res.status !== 401 || res.body.error !== "unauthorized") bad("an unsigned request to " + path + " was answered " + res.status);
}
const forged = post("restart", { product: "fennec" });
forged.headers["x-foxden-signature"] = sign("cd".repeat(32), "POST", forged.path, forged.headers["x-foxden-time"], forged.headers["x-foxden-nonce"], forged.body);
if ((await service.handle(forged)).status !== 401) bad("a request signed with another key was let in");
if (ran.length > 0) bad("an unsigned request ran " + JSON.stringify(ran[0].argv));

// (c) what is not on the list does not exist.
for (const op of ["restore", "init", "cloud", "self-update", "db", "db-upgrade", "logs", "console", "exec", "shell"]) {
  const res = await service.handle(post(op, { product: "fennec", argv: ["restore", "--yes"] }));
  if (res.status !== 404) bad("the operation " + op + " is on offer (" + res.status + ")");
}
if ((await service.handle(post("restart", { product: "fennec", argv: ["--host", "evil"] }))).status !== 400) bad("an operation accepted a parameter it does not take");
if (ran.length > 0) bad("a name off the list ran " + JSON.stringify(ran[0].argv));

// (d) the keys that stay on the box.
for (const key of ["FOXDEN_CONTROL_KEY", "FOXDEN_CONTROL_SOCKET", "APP_SECRET", "AUTH_SECRET", "DATABASE_URL", "POSTGRES_PASSWORD", "CODEFOX_BOX_KEY", "UPDATER_SECRET", "UPDATER_REGISTRY_TOKEN", "CRM_REGISTRY", "TAG", "COMPOSE_FILE", "BACKUP_PASSPHRASE_FILE", "BACKUP_ALERT_CMD", "BACKUP_HEARTBEAT_CMD", "BACKUP_RCLONE_REMOTE", "CAPE_RECORDINGS_REMOTE", "LIBRARY_FILES_REMOTE"]) {
  for (const [op, params] of [["config-set", { product: "fennec", key, value: S }], ["config-unset", { product: "fennec", key }]]) {
    const res = await service.handle(post(op, params));
    if (res.status !== 400) bad(op + " " + key + " was accepted from the web (" + res.status + ")");
  }
}
if ((await service.handle(post("suite-set", { values: { UPDATER_REGISTRY_TOKEN: S } }))).status !== 400) bad("the registry token was accepted as a shared fact from the web");
if (ran.length > 0) bad("a refused key ran " + JSON.stringify(ran[0].argv));

// (e) a value: stdin only, and never back.
const accepted = await service.handle(post("config-set", { product: "fennec", key: "SEED_ORG_NAME", value: S }));
if (accepted.status !== 202) bad("a plain config-set was refused: " + JSON.stringify(accepted.body));
await service.idle();
if (ran.length !== 1) bad("config-set ran " + ran.length + " commands");
if (ran[0].argv[0] !== BIN || ran[0].argv[1] !== "--agent") bad("the service ran something other than this binary in agent mode: " + JSON.stringify(ran[0].argv));
if (ran[0].argv.join(" ").includes(S)) bad("a value reached argv: it is in the process list of the box");
if (ran[0].stdin !== S) bad("the value did not reach the child on stdin");
const job = await service.handle(signed("GET", "/v1/jobs/" + accepted.body.job));
if (JSON.stringify(job).includes(S)) bad("a value came back in a job result");
if (JSON.stringify(lines).includes(S)) bad("a value was written to the log");
if (!lines.some((l) => l.kind === "op" && l.op === "config-set" && l.state === "failed")) bad("the operation left no line in the log");

// (f) the off-site destination: typed fields only, the key pair on stdin and never back.
const before = ran.length;
const pair = { accessKeyId: "AKIASENTINEL7d1e4c90", secretAccessKey: "SENTINELoffsite/secret+7d1e4c90b2a1" };
for (const params of [
  { remote: ":s3,access_key_id=A,secret_access_key=B:bucket/path", ...pair },
  { provider: "s3", bucket: ":s3,access_key_id=A,secret_access_key=B:bucket", ...pair },
  { provider: "s3", bucket: "other-remote:bucket", ...pair },
  { provider: "s3", bucket: "--config", ...pair },
  { provider: "s3", bucket: "acme backups;reboot", ...pair },
  { provider: "s3", bucket: "acme-backups", prefix: "../../etc", ...pair },
  { provider: "s3", bucket: "acme-backups", prefix: "--config=/etc/shadow", ...pair },
  { provider: "s3", bucket: "acme-backups", endpoint: "http://plain.example.com", ...pair },
  { provider: "s3", bucket: "acme-backups", endpoint: "https://s3.example.com,provider=Other", ...pair },
  { provider: "sftp", bucket: "acme-backups", ...pair },
  { provider: "s3", bucket: "acme-backups", accessKeyId: pair.accessKeyId, secretAccessKey: "two\nlines = of config" },
  { provider: "s3", bucket: "acme-backups", accessKeyId: pair.accessKeyId },
]) {
  const res = await service.handle(post("backup-offsite-set", params));
  if (res.status !== 400) bad("backup-offsite-set accepted " + JSON.stringify(params).slice(0, 90) + " (" + res.status + ")");
}
if (ran.length !== before) bad("a refused off-site destination ran " + JSON.stringify(ran[before].argv));
const offsite = await service.handle(post("backup-offsite-set", { provider: "s3", bucket: "acme-backups", prefix: "prod", endpoint: "https://acct.r2.cloudflarestorage.com", region: "auto", ...pair }));
if (offsite.status !== 202) bad("a typed off-site destination was refused: " + JSON.stringify(offsite.body));
await service.idle();
const set = ran[before];
if (JSON.stringify(set.argv) !== JSON.stringify([BIN, "--agent", "--yes", "backup", "offsite", "set", "--provider", "s3", "--bucket", "acme-backups", "--prefix", "prod", "--endpoint", "https://acct.r2.cloudflarestorage.com", "--region", "auto", "--keys-stdin"])) bad("backup-offsite-set ran " + JSON.stringify(set.argv));
if (JSON.parse(set.stdin).secretAccessKey !== pair.secretAccessKey) bad("the key pair did not reach the child on stdin");
const offsiteJob = await service.handle(signed("GET", "/v1/jobs/" + offsite.body.job));
for (const secret of [pair.secretAccessKey, pair.accessKeyId]) {
  if (set.argv.join(" ").includes(secret)) bad("an off-site key reached argv");
  if (JSON.stringify(offsiteJob).includes(secret)) bad("an off-site key came back in a job result");
  if (JSON.stringify(lines).includes(secret)) bad("an off-site key was written to the log");
}

// (g) adding a product: one fixed line, the product the only word a request chooses.
const added = ran.length;
for (const params of [{ product: "fennec" }, { product: "management" }, { product: "pulse" }, { product: "pampas,recall" }, { product: "--force" }, { product: "pampas", domain: "evil.example" }, { product: "pampas", adminEmail: "evil@evil.example" }, {}]) {
  const res = await service.handle(post("product-add", params));
  if (res.status !== 400) bad("product-add accepted " + JSON.stringify(params) + " (" + res.status + ")");
}
if (ran.length !== added) bad("a refused product-add ran " + JSON.stringify(ran[added].argv));
const add = await service.handle(post("product-add", { product: "pampas" }));
if (add.status !== 202) bad("product-add of an installable product was refused: " + JSON.stringify(add.body));
await service.idle();
if (JSON.stringify(ran[added].argv) !== JSON.stringify([BIN, "--agent", "--yes", "init", "--products", "pampas,management", "--env-file", "-"])) bad("product-add ran " + JSON.stringify(ran[added].argv));
if (ran[added].stdin !== "FOXDEN_DOMAIN=example.com\nFOXDEN_ADMIN_EMAIL=owner@example.com\n") bad("product-add handed init something other than the box own domain and address: " + JSON.stringify(ran[added].stdin));
if (ran.length !== added + 1) bad("product-add went on after init failed");
' 2>&1; then
  pass "a stranger gets 401, a name off the list 404, a box-only key 400, and a value rides stdin and never comes back"
  pass "the off-site destination is typed fields with its keys on stdin; product-add runs one fixed init line"
else
  fail "the control service let a stranger in, ran something off its list, or let a value reach argv, a result or the log"
fi

echo
if [ "$fails" -gt 0 ]; then
  echo "security-check.sh: ${fails} failure(s)"
  exit 1
fi
echo "security-check.sh: green"
