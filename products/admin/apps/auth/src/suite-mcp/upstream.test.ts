import { describe, expect, it } from "vitest";
import { rpc } from "./upstream";

const call = (res: Response) =>
  rpc({
    url: "https://p.test/api/mcp",
    token: "t",
    method: "tools/list",
    timeoutMs: 1_000,
    fetchImpl: (async () => res) as unknown as typeof fetch,
  });

describe("one upstream request", () => {
  it("reads an SSE body, picking the response to its own request", async () => {
    const body =
      'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}\n\n' +
      'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"tools":[]}}\n\n';
    const res = new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    expect(await call(res)).toEqual({ kind: "ok", message: { result: { tools: [] } } });
  });

  it("names a refusal by status and never echoes the body", async () => {
    expect(await call(new Response("secret detail", { status: 403 }))).toEqual({ kind: "http", status: 403 });
  });

  it("calls a non-JSON-RPC body what it is", async () => {
    expect(await call(new Response("<html>", { status: 200 }))).toEqual({ kind: "bad_response" });
  });

  it("tells a network failure from a timeout", async () => {
    const boom = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect(await rpc({ url: "https://p.test", token: "t", method: "x", timeoutMs: 10, fetchImpl: boom })).toEqual({
      kind: "network",
    });
  });
});
