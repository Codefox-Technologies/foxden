import { createServer } from "node:http";

let calls = 0;
let inFlight = 0;
let delayNext = false;
const server = createServer(async (request, response) => {
  if (request.method === "GET" && request.url === "/calls") {
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ calls, inFlight }));
    return;
  }
  if (request.method === "POST" && request.url === "/delay-next") {
    delayNext = true;
    response.writeHead(204).end();
    return;
  }
  // Answers as Codefox Admin's gateway does: the smoke stack is connected to "Admin" here.
  if (request.method !== "POST" || request.url !== "/api/llm/complete") {
    response.writeHead(404).end();
    return;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  const input = JSON.parse(Buffer.concat(chunks).toString()) as { system: string; user: string };
  const context = JSON.parse(input.user) as { conversation: Array<{ id: string }>; evidence: Array<{ chunkId: string; text: string }> };
  calls += 1;
  const delayed = delayNext;
  delayNext = false;
  inFlight += 1;
  if (delayed) await new Promise((resolve) => setTimeout(resolve, 10_000));
  const summary = input.system.includes("Write an INTERNAL summary");
  const evidence = context.evidence[0];
  const output = summary
    ? { body: "Internal standalone summary.", messageIds: context.conversation.map((message) => message.id) }
    : { decision: "draft", body: "The standalone information desk opens at 09:00 on weekdays.", evidence: [{ chunkId: evidence?.chunkId, quote: "The standalone information desk opens at 09:00 on weekdays." }], reason: null };
  inFlight -= 1;
  response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
    v: 2,
    text: JSON.stringify(output),
    provider: "admin",
    model: "fixture-routed",
    usage: { inputTokens: 37, outputTokens: 19, cacheWriteTokens: 0, cacheReadTokens: 0 },
    latencyMs: 1,
    evaluated: true,
  }));
});

await new Promise<void>((resolve) => server.listen(3026, "0.0.0.0", resolve));
const stop = () => server.close(() => process.exit(0));
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
