/**
 * Tier 2 rig: callback sink. Runs as a container on canary-net (container→host
 * is firewalled on the dev box, so the bot cannot POST to the host directly).
 * Every callback the canary bot sends lands as one JSONL line in
 * /app/rig-out/callbacks.jsonl, which the host orchestrator tails through the
 * bind mount. Signature verification is deliberately skipped — the rig owns
 * both ends and asserts on content, not authenticity.
 */
const http = require("node:http");
const fs = require("node:fs");

const PORT = Number(process.env.RIG_LISTENER_PORT || 8788);
const OUT = process.env.RIG_LISTENER_OUT || "/app/rig-out/callbacks.jsonl";

http
  .createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        body = { unparsed: raw.slice(0, 2000) };
      }
      try {
        fs.appendFileSync(OUT, JSON.stringify({ receivedAt: Date.now(), body }) + "\n");
      } catch (err) {
        console.error("[listener] append failed:", err.message);
      }
      // chat_command callbacks read a JSON body for the reply; everything else
      // ignores the response entirely, so one shape serves both.
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, reply: "" }));
    });
  })
  .listen(PORT, "0.0.0.0", () => {
    console.log(`[listener] listening on :${PORT} -> ${OUT}`);
  });
