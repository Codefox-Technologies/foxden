#!/usr/bin/env bash
# shellcheck disable=SC2015,SC2016  # `pass` and `fail` always succeed; single-quoted scripts run in the container
# The renderer drill (design §10; phase 2's WS4 acceptance). It builds the renderer's
# image from this tree (or takes IMAGE=<tag>), starts it through docker-compose.deploy.yml itself, so
# with exactly the box's settings (read-only, a tmpfs /tmp, no capabilities, renderer/seccomp.json, its
# own user, its memory, CPU and process limits, the internal `render` network), puts an "evil" listener
# on that network beside it, and proves, inside the container:
#
#   1. outbound   a connection off the box fails, and no name resolves
#   2. requests   a page naming the evil listener every way a page can (an image, CSS, @import, a
#                 stylesheet, a script, a frame, fetch, a beacon, a WebSocket, a preconnect, a meta
#                 refresh) is printed, its refused requests are in the interception log, and the
#                 listener heard nothing, though the network itself would have let it through
#   3. read-only  writing to / and to the server's own directory fails (only the tmpfs takes a write)
#   4. memory     a page allocating past the memory limit is stopped and answered `out-of-memory`:
#                 once in V8's heap (held to half the limit), once in buffers outside it (the
#                 container's limit, whose killer takes the browser and never the server)
#   5. deadline   an endless script is killed at the deadline and answered `deadline`
#   6. pages      a 600-page document is refused (`too-many-pages`) at a cap of 500
#
# and that the renderer is healthy after each refusal, runs as its own user with no capabilities, and
# rendered with Chromium's own sandbox on (the image has no way to turn it off, and Chromium refuses to
# start without one).
#
# Everything it makes is named library-renderer-drill-* and removed by name at the end; the image it
# builds is kept (IMAGE, default library-renderer:drill) unless KEEP_IMAGE=no. Needs docker with
# compose, and network for the image's apt and the browser's download. Run from anywhere:
#   products/library/scripts/renderer-drill.sh
#   IMAGE=library-renderer:ws4-dev BUILD=no products/library/scripts/renderer-drill.sh
set -euo pipefail

LIB=$(cd "$(dirname "$0")/.." && pwd)
IMAGE=${IMAGE:-library-renderer:drill}
BUILD=${BUILD:-yes}
KEEP_IMAGE=${KEEP_IMAGE:-yes}
PROJECT="library-renderer-drill-$$"
EVIL="$PROJECT-evil"
WORK=$(mktemp -d)
REGISTRY="library-renderer-drill"
TAG="drill-$$"
MEMORY=${LIBRARY_RENDERER_MEMORY:-1g}

fails=0
pass() { echo "ok    $1"; }
fail() { echo "FAIL  $1"; fails=$((fails + 1)); }

cleanup() {
  docker rm -f "$EVIL" >/dev/null 2>&1 || true
  (cd "$WORK/stack" 2>/dev/null && compose down --timeout 5 >/dev/null 2>&1) || true
  docker image rm "$REGISTRY/codefox-library-renderer:$TAG" >/dev/null 2>&1 || true
  if [ "$KEEP_IMAGE" = no ] && [ "$BUILD" = yes ]; then docker image rm "$IMAGE" >/dev/null 2>&1 || true; fi
  rm -rf "$WORK"
}
trap cleanup EXIT

# The compose file wants POSTGRES_PASSWORD rendered even for one service; nothing here uses it.
compose() { POSTGRES_PASSWORD=drill LIBRARY_REGISTRY="$REGISTRY" TAG="$TAG" LIBRARY_RENDERER_MEMORY="$MEMORY" docker compose -p "$PROJECT" -f docker-compose.deploy.yml "$@"; }

if [ "$BUILD" = yes ]; then
  echo "== building $IMAGE"
  rsync -aL "$LIB/renderer/" "$WORK/ctx/"
  docker build -q -t "$IMAGE" --build-arg GIT_SHA=drill "$WORK/ctx" >/dev/null
fi
docker tag "$IMAGE" "$REGISTRY/codefox-library-renderer:$TAG"
echo "image $IMAGE: $(docker image inspect -f '{{.Size}}' "$IMAGE" | awk '{ printf "%.0f MB", $1 / 1e6 }')"

# The stack's own files, as the deploy copies them to /opt/library: the compose file and the profile.
mkdir -p "$WORK/stack/renderer"
cp "$LIB/docker-compose.deploy.yml" "$WORK/stack/"
cp "$LIB/renderer/seccomp.json" "$WORK/stack/renderer/"
cd "$WORK/stack"
compose up -d --no-deps renderer >/dev/null
NETWORK="${PROJECT}_render"
[ "$(docker network inspect -f '{{.Internal}}' "$NETWORK")" = true ] && pass "the render network is internal" || fail "the render network is not internal"

# The evil listener: anything that opens a connection to it is logged, whatever it speaks.
docker run -d --name "$EVIL" --network "$NETWORK" --network-alias evil --read-only --cap-drop ALL --entrypoint node "$IMAGE" \
  -e 'require("net").createServer((s) => { console.log("HIT " + s.remoteAddress); s.on("data", (d) => console.log("DATA " + d.toString("latin1").split("\r\n")[0])); s.on("error", () => {}); s.end(); }).listen(8080, () => console.log("listening"))' >/dev/null

in_renderer() { compose exec -T renderer "$@"; }

echo "== waiting for the renderer's self-test"
for _ in $(seq 1 60); do
  in_renderer node -e 'fetch("http://127.0.0.1:3482/health").then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))' >/dev/null 2>&1 && break
  sleep 1
done
healthy() { in_renderer node -e 'fetch("http://127.0.0.1:3482/health").then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))' >/dev/null 2>&1; }
healthy && pass "healthy: its self-test rendered with Chromium's sandbox on" || { fail "never healthy"; compose logs renderer | tail -20; exit 1; }

# One render, inside the container: the case's page is made there, posted to 127.0.0.1:3482, and the
# answer printed as `<status> <ms> <blocked> <error or pdf bytes>`.
CLIENT='
const [kind, timeoutMs, maxPages] = process.argv.slice(1);
const evil = "http://evil:8080";
const pages = {
  plain: "<!doctype html><html><body><h1>Plain</h1><p>Just text.</p></body></html>",
  external: `<!doctype html><html><head>
    <link rel="stylesheet" href="${evil}/sheet.css"><link rel="preconnect" href="${evil}"><link rel="prefetch" href="${evil}/prefetch">
    <meta http-equiv="refresh" content="0;url=${evil}/refresh">
    <style>@import url("${evil}/import.css"); body { background: url("${evil}/background.png"); } @font-face { font-family: X; src: url("${evil}/font.woff2"); } p { font-family: X; }</style>
    <script src="${evil}/script.js"></script></head><body>
    <h1>External</h1><p>An image from another site:</p><img src="${evil}/image.png"><img srcset="${evil}/srcset.png 2x">
    <iframe src="${evil}/frame"></iframe><video src="${evil}/video.mp4"></video>
    <script>
      fetch("${evil}/fetch").catch(() => {});
      try { navigator.sendBeacon("${evil}/beacon", "x"); } catch {}
      try { new WebSocket("ws://evil:8080/socket"); } catch {}
      try { const x = new XMLHttpRequest(); x.open("GET", "${evil}/xhr"); x.send(); } catch {}
      new Image().src = "${evil}/script-image.png";
      setTimeout(() => { location.href = "${evil}/location"; }, 0);
    </script>
    <form id="f" action="${evil}/form" method="post"><input name="x" value="y"></form>
    <script>document.getElementById("f").submit();</script></body></html>`,
  memory: "<!doctype html><html><body><p>Hoarding</p><script>const a = []; for (;;) a.push(new Array(1e6).fill(Math.random()));</script></body></html>",
  buffers: "<!doctype html><html><body><p>Hoarding outside the heap</p><script>const a = []; for (;;) a.push(new Float64Array(1e7).fill(1));</script></body></html>",
  loop: "<!doctype html><html><body><p>Spinning</p><script>for (;;) {}</script></body></html>",
  pages: "<!doctype html><html><head><style>p { break-after: page; }</style></head><body>" + Array.from({ length: 600 }, (_, i) => `<p>Page ${i + 1}</p>`).join("") + "</body></html>",
};
const t = Date.now();
fetch("http://127.0.0.1:3482/render", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ html: pages[kind], page: { size: "A4", margin: { top: 15, right: 15, bottom: 15, left: 15 } }, timeoutMs: Number(timeoutMs), maxPages: Number(maxPages) }) })
  .then(async (r) => {
    const body = Buffer.from(await r.arrayBuffer());
    const what = r.headers.get("content-type") === "application/pdf" ? `pdf:${body.length}:${r.headers.get("x-render-pages")}` : JSON.parse(body.toString()).error;
    console.log(`${r.status} ${Date.now() - t} ${r.headers.get("x-render-blocked") ?? 0} ${what}`);
  }, (e) => console.log(`000 ${Date.now() - t} 0 ${e.message}`));
'
render() { in_renderer node -e "$CLIENT" "$@"; }

echo "== 1. outbound"
out=$(in_renderer node -e '
const net = require("net"); const dns = require("dns");
const tcp = new Promise((r) => { const s = net.connect({ host: "1.1.1.1", port: 443 }); s.setTimeout(5000, () => { s.destroy(); r("timeout"); }); s.on("connect", () => { s.destroy(); r("CONNECTED"); }); s.on("error", (e) => r(e.code)); });
const name = new Promise((r) => dns.lookup("example.com", (e, a) => r(e ? e.code : `RESOLVED ${a}`)));
Promise.all([tcp, name]).then(([a, b]) => console.log(`${a} ${b}`));
' 2>&1)
case "$out" in *CONNECTED*|*RESOLVED*) fail "outbound: $out" ;; *) pass "outbound: a connection to 1.1.1.1:443 and a lookup of example.com both fail ($out)" ;; esac

echo "== 2. requests"
read -r status _ blocked what <<<"$(render external 30000 50)"
hits=$(docker logs "$EVIL" 2>&1 | grep -c '^HIT' || true)
logged=$(compose logs renderer 2>&1 | grep -c 'blocked .* request(s): .*evil:8080' || true)
if [ "$status" = 200 ] && [ "${what%%:*}" = pdf ] && [ "$blocked" -ge 1 ] && [ "$hits" -eq 0 ] && [ "$logged" -ge 1 ]; then
  pass "requests: printed ($what), $blocked request(s) refused and in the interception log, the evil listener heard nothing"
else
  fail "requests: status $status, $what, $blocked refused, $logged log line(s), $hits hit(s) on the listener"
fi
compose logs renderer 2>&1 | grep 'blocked .* request(s)' | tail -1 | sed 's/^/      /' | cut -c1-400
# The same network lets a plain socket through: it is Chromium's refusal that held, not luck.
reach=$(in_renderer node -e 'const s = require("net").connect(8080, "evil"); s.on("connect", () => { console.log("reached"); s.destroy(); }); s.on("error", (e) => console.log(e.code));' 2>&1)
[ "$reach" = reached ] && pass "control: a plain socket does reach the listener, so the refusal above is the browser's" || fail "control: the listener was not reachable ($reach), so case 2 proves less than it says"
docker logs "$EVIL" 2>&1 | grep -q '^HIT' && echo "      (the control's own connection is the listener's one hit)"

echo "== 3. read-only"
out=$(in_renderer sh -c 'for p in /drill /srv/renderer/drill /opt/chromium/drill /home/drill; do if (echo x > "$p") 2>/dev/null; then echo "WROTE $p"; fi; done; (echo x > /tmp/drill) && rm /tmp/drill && echo tmp-ok' 2>&1)
case "$out" in *WROTE*) fail "read-only: $out" ;; *tmp-ok*) pass "read-only: /, the server's and the browser's directories refuse a write; only the tmpfs takes one" ;; *) fail "read-only: $out" ;; esac
uid=$(in_renderer id -u)
caps=$(in_renderer sh -c 'grep CapEff /proc/1/status' | awk '{print $2}')
[ "$uid" = 10482 ] && [ "$caps" = 0000000000000000 ] && pass "runs as uid $uid with no capabilities" || fail "runs as uid $uid with capabilities $caps"

echo "== 4. memory (limit $MEMORY)"
read -r status ms _ what <<<"$(render memory 120000 50)"
[ "$status" = 422 ] && [ "$what" = out-of-memory ] && pass "memory: stopped after ${ms} ms and answered out-of-memory" || fail "memory: $status $what after $ms ms"
healthy && pass "healthy after the memory case" || fail "unhealthy after the memory case"
read -r status ms _ what <<<"$(render buffers 120000 50)"
[ "$status" = 422 ] && [ "$what" = out-of-memory ] && pass "memory outside the heap: stopped after ${ms} ms and answered out-of-memory" || fail "memory outside the heap: $status $what after $ms ms"
healthy && pass "healthy after the second memory case: the server outlived it" || fail "unhealthy after the second memory case"

echo "== 5. deadline"
read -r status ms _ what <<<"$(render loop 3000 50)"
[ "$status" = 422 ] && [ "$what" = deadline ] && [ "$ms" -lt 10000 ] && pass "deadline: an endless script killed at 3 s (answered in $ms ms)" || fail "deadline: $status $what after $ms ms"
# The pattern is bracketed so the search does not find its own command line.
left=$(in_renderer sh -c 'for p in /proc/[0-9]*; do { tr "\0" " " < "$p/cmdline"; echo; } 2>/dev/null; done | grep -c "[c]hrome-headless-shell" || true')
[ "$left" = 0 ] && pass "no browser process outlives its render" || fail "$left browser process(es) left after the deadline"
healthy && pass "healthy after the deadline case" || fail "unhealthy after the deadline case"

echo "== 6. pages"
read -r status ms _ what <<<"$(render pages 60000 500)"
[ "$status" = 422 ] && [ "$what" = too-many-pages ] && pass "pages: a 600-page document refused at a cap of 500 ($ms ms)" || fail "pages: $status $what"
read -r status _ _ what <<<"$(render plain 30000 1)"
[ "$status" = 200 ] && pass "a plain page still renders after all of it ($what)" || fail "a plain page did not render after the cases: $status $what"

echo
if [ "$fails" -eq 0 ]; then echo "renderer drill: every case passed"; else echo "renderer drill: $fails case(s) FAILED"; compose logs renderer | tail -30; exit 1; fi
