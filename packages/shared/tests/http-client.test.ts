import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, apiFetch, readErrorBody } from "../src/http/client.ts";

function answer(status: number, body: unknown, type = "application/json") {
  const text = body === undefined ? null : typeof body === "string" ? body : JSON.stringify(body);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(text, { status, headers: { "content-type": type } })));
}

afterEach(() => vi.unstubAllGlobals());

describe("readErrorBody", () => {
  it.each([
    ["Communications' envelope", { error: { code: "embed_settings_changed", message: "Changed elsewhere." } }, "Changed elsewhere.", "embed_settings_changed"],
    ["Corsac's string", { error: "Field is locked." }, "Field is locked.", undefined],
    ["problem+json", { type: "about:blank", title: "Conflict", status: 409, detail: "Revision moved.", code: "revision_conflict" }, "Revision moved.", "revision_conflict"],
    ["Pampas' code-only body", { code: "rate_limited" }, undefined, "rate_limited"],
    ["Nest's message array", { message: ["name is required", "email is invalid"] }, "name is required; email is invalid", undefined],
  ])("reads %s", (_name, body, message, code) => {
    expect(readErrorBody(body)).toEqual({ message, code });
  });
});

describe("apiFetch", () => {
  it("returns the parsed body", async () => {
    answer(200, { data: { id: 1 } });
    expect(await apiFetch("/x")).toEqual({ data: { id: 1 } });
  });

  it("resolves 204 to undefined", async () => {
    answer(204, undefined);
    expect(await apiFetch("/x")).toBeUndefined();
  });

  it("sends a string body as JSON unless told otherwise", async () => {
    answer(200, {});
    await apiFetch("/x", { method: "POST", body: "{}" });
    const init = vi.mocked(fetch).mock.calls[0]![1]!;
    expect(new Headers(init.headers).get("content-type")).toBe("application/json");
  });

  it("leaves a FormData body's type to the browser", async () => {
    answer(200, {});
    await apiFetch("/x", { method: "POST", body: new FormData() });
    const init = vi.mocked(fetch).mock.calls[0]![1]!;
    expect(new Headers(init.headers).has("content-type")).toBe(false);
  });

  it("throws the server's message and code", async () => {
    answer(409, { error: { code: "ai_policy_changed", message: "Someone saved first." } });
    const err = await apiFetch<never>("/x").catch((e: ApiError) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 409, code: "ai_policy_changed", message: "Someone saved first." });
  });

  it("says something human when the server said nothing usable", async () => {
    answer(502, "<html>Bad Gateway</html>", "text/html");
    const err = await apiFetch<never>("/x").catch((e: ApiError) => e);
    expect(err).toMatchObject({ status: 502, code: "request_failed" });
    expect(err.message).not.toMatch(/502|Bad Gateway/);
  });

  it("turns a request that never completed into OFFLINE", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    const err = await apiFetch<never>("/x").catch((e: ApiError) => e);
    expect(err).toMatchObject({ status: ApiError.OFFLINE, code: "offline" });
    expect(err.message).not.toMatch(/Failed to fetch/);
  });

  it("rethrows an abort untouched — the caller asked for it", async () => {
    const abort = new DOMException("aborted", "AbortError");
    vi.stubGlobal("fetch", vi.fn(async () => { throw abort; }));
    await expect(apiFetch("/x")).rejects.toBe(abort);
  });
});
