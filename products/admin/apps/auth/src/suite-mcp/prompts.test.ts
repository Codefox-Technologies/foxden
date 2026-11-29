import { describe, expect, it, vi } from "vitest";
import { handleSuiteMessage, ToolCache, type GatewayDeps, type Reach } from "./gateway";
import { parseToolFilter } from "./toolsets";
import { PROMPT_LIST_MAX_PAGES, PROMPT_PAGE_SIZE } from "./prompts";

/**
 * The gateway's prompts against fake upstreams: the suite's workflows listed only where every tool they
 * name is listed, each product's own prompts aggregated as `<prefix>_<prompt>` and forwarded unchanged.
 */

const ARCTIC = "https://meet.test/api/mcp";
const FENNEC = "https://crm.test/mcp";
const CORSAC = "https://sign.test/api/mcp";

const FENNEC_TOOLS = ["search_records", "get_deal", "add_note", "create_task", "list_pipelines", "move_deal_stage"];
const CORSAC_TOOLS = ["list_templates", "get_template", "create_document_from_template", "get_document", "send_document"];

type Body = { method: string; params?: Record<string, unknown> };
type Product = { tools: string[]; prompts?: unknown[] | "none" | ((body: Body, signal?: AbortSignal) => Response | Promise<Response>); get?: (body: Body) => unknown };

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

function fakeFetch(products: Record<string, Product>) {
  const calls: Array<{ url: string; method: string; auth: string | null; body: Body }> = [];
  const impl = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Body;
    calls.push({ url, method: body.method, auth: new Headers(init.headers).get("authorization"), body });
    const p = products[url];
    if (!p) return new Response("no", { status: 404 });
    if (body.method === "tools/list") return json({ jsonrpc: "2.0", id: 1, result: { tools: p.tools.map((name) => ({ name, inputSchema: { type: "object" } })) } });
    if (body.method === "prompts/list") {
      if (typeof p.prompts === "function") return p.prompts(body, init.signal ?? undefined);
      return p.prompts === undefined || p.prompts === "none"
        ? json({ jsonrpc: "2.0", id: 1, error: { code: -32601, message: "Method not found: prompts/list" } })
        : json({ jsonrpc: "2.0", id: 1, result: { prompts: p.prompts } });
    }
    if (body.method === "prompts/get" && p.get) return json({ jsonrpc: "2.0", id: 1, result: p.get(body) });
    return json({ jsonrpc: "2.0", id: 1, error: { code: -32601, message: `Method not found: ${body.method}` } });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

const salesReach = (): Reach => ({
  upstreams: [
    { app: "fennec", prefix: "fennec", url: FENNEC },
    { app: "corsac", prefix: "corsac", url: CORSAC },
  ],
  skipped: [{ app: "recall", prefix: "arctic", reason: "no_grant" }],
  admin: null,
});

function deps(over: Partial<GatewayDeps> & { fetchImpl: typeof fetch }): GatewayDeps {
  return {
    identityId: "idn_mo",
    reach: async () => salesReach(),
    mint: async (app) => ({ ok: true, token: `jws-for-${app}` }),
    cache: new ToolCache(),
    listTimeoutMs: 50,
    callTimeoutMs: 50,
    ...over,
  };
}

type PromptList = { result?: { prompts: Array<{ name: string; title?: string; description?: string; arguments?: unknown }>; nextCursor?: string }; error?: { code: number; message: string } };
type PromptGot = { result?: { description?: string; messages: Array<{ role: string; content: { type: string; text: string } }> } & Record<string, unknown>; error?: { code: number; message: string } };

const listPrompts = (d: GatewayDeps, params: Record<string, unknown> = {}) =>
  handleSuiteMessage({ jsonrpc: "2.0", id: 4, method: "prompts/list", params }, d) as Promise<PromptList>;
const getPrompt = (d: GatewayDeps, name: string, args: Record<string, unknown> = {}) =>
  handleSuiteMessage({ jsonrpc: "2.0", id: 5, method: "prompts/get", params: { name, arguments: args } }, d) as Promise<PromptGot>;

const CORSAC_PROMPT = {
  name: "chase_signatures",
  title: "Chase signatures",
  description: "Remind every signer who is late.",
  arguments: [{ name: "days", description: "How late", required: false }],
};

const sales = () => fakeFetch({ [FENNEC]: { tools: FENNEC_TOOLS }, [CORSAC]: { tools: CORSAC_TOOLS, prompts: [CORSAC_PROMPT] } });

describe("advertising prompts", () => {
  it("names the prompts capability at initialize and at server/discover", async () => {
    const d = deps({ fetchImpl: sales().impl });
    const init = (await handleSuiteMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }, d)) as { result: { capabilities: unknown } };
    expect(init.result.capabilities).toEqual({ tools: {}, prompts: {}, resources: {} });
    const found = (await handleSuiteMessage({ jsonrpc: "2.0", id: 2, method: "server/discover" }, d)) as { result: { capabilities: unknown } };
    expect(found.result.capabilities).toEqual({ tools: {}, prompts: {}, resources: {} });
  });
});

describe("prompts/list", () => {
  it("lists a workflow whose every tool is reached, not one that needs an app the person lacks, then each product's own prompts", async () => {
    const { impl } = sales();
    const res = await listPrompts(deps({ fetchImpl: impl }));
    const names = res.result!.prompts.map((p) => p.name);
    expect(names).toContain("foxden_lead_to_signed_deal");
    // Arctic is not reached, so neither the briefing nor the follow-up is offered.
    expect(names).not.toContain("foxden_account_briefing");
    expect(names).not.toContain("foxden_meeting_follow_up");
    // Fennec speaks no prompts (Method not found) and lists none; Corsac's comes prefixed, arguments verbatim.
    const corsac = res.result!.prompts.find((p) => p.name === "corsac_chase_signatures");
    expect(corsac).toEqual({
      name: "corsac_chase_signatures",
      title: "Corsac: Chase signatures",
      description: "Corsac: Remind every signer who is late.",
      arguments: CORSAC_PROMPT.arguments,
    });
    expect(names.indexOf("foxden_lead_to_signed_deal")).toBeLessThan(names.indexOf("corsac_chase_signatures"));
    expect(res.result!.nextCursor).toBeUndefined();
    const workflow = res.result!.prompts.find((p) => p.name === "foxden_lead_to_signed_deal")!;
    expect(workflow.arguments).toEqual(expect.arrayContaining([expect.objectContaining({ name: "deal", required: true })]));
  });

  it("drops a workflow when the person's role does not list one of its tools", async () => {
    const { impl } = fakeFetch({ [FENNEC]: { tools: FENNEC_TOOLS.filter((t) => t !== "move_deal_stage") }, [CORSAC]: { tools: CORSAC_TOOLS } });
    const names = (await listPrompts(deps({ fetchImpl: impl }))).result!.prompts.map((p) => p.name);
    expect(names).not.toContain("foxden_lead_to_signed_deal");
  });

  it("follows a product's nextCursor, each page with a token of its own, and lists every page", async () => {
    let n = 0;
    const pages: Record<string, { prompts: unknown[]; nextCursor?: string }> = {
      first: { prompts: [{ name: "one" }, { name: "two" }], nextCursor: "c2" },
      c2: { prompts: [{ name: "three" }], nextCursor: "c3" },
      c3: { prompts: [{ name: "four" }] },
    };
    const prompts = (body: Body) => json({ jsonrpc: "2.0", id: 1, result: pages[(body.params?.cursor as string | undefined) ?? "first"] });
    const { impl, calls } = fakeFetch({ [FENNEC]: { tools: FENNEC_TOOLS }, [CORSAC]: { tools: CORSAC_TOOLS, prompts } });
    const d = deps({ fetchImpl: impl, mint: async (app) => ({ ok: true, token: `jws-${app}-${++n}` }) });
    const names = (await listPrompts(d)).result!.prompts.map((p) => p.name).filter((p) => p.startsWith("corsac_"));
    expect(names).toEqual(["corsac_one", "corsac_two", "corsac_three", "corsac_four"]);
    const asked = calls.filter((c) => c.method === "prompts/list" && c.url === CORSAC);
    expect(asked.map((c) => c.body.params?.cursor)).toEqual([undefined, "c2", "c3"]);
    expect(new Set(asked.map((c) => c.auth)).size).toBe(3);
  });

  it("stops following nextCursor after PROMPT_LIST_MAX_PAGES pages, keeping what they listed", async () => {
    let page = 0;
    const prompts = () => {
      page += 1;
      return json({ jsonrpc: "2.0", id: 1, result: { prompts: [{ name: `p${page}` }], nextCursor: `c${page}` } });
    };
    const { impl, calls } = fakeFetch({ [FENNEC]: { tools: FENNEC_TOOLS }, [CORSAC]: { tools: CORSAC_TOOLS, prompts } });
    const names = (await listPrompts(deps({ fetchImpl: impl }))).result!.prompts.map((p) => p.name).filter((p) => p.startsWith("corsac_"));
    expect(names).toHaveLength(PROMPT_LIST_MAX_PAGES);
    expect(calls.filter((c) => c.method === "prompts/list" && c.url === CORSAC)).toHaveLength(PROMPT_LIST_MAX_PAGES);
  });

  it("stops at a cursor the product already gave, and lists a prompt it repeats once", async () => {
    // Was: a product answering the same nextCursor every time was asked PROMPT_LIST_MAX_PAGES times, and
    // its prompts were listed once per page.
    const prompts = () => json({ jsonrpc: "2.0", id: 1, result: { prompts: [{ name: "again" }, { name: "again" }], nextCursor: "same" } });
    const { impl, calls } = fakeFetch({ [FENNEC]: { tools: FENNEC_TOOLS }, [CORSAC]: { tools: CORSAC_TOOLS, prompts } });
    const names = (await listPrompts(deps({ fetchImpl: impl }))).result!.prompts.map((p) => p.name).filter((p) => p.startsWith("corsac_"));
    expect(names).toEqual(["corsac_again"]);
    expect(calls.filter((c) => c.method === "prompts/list" && c.url === CORSAC).map((c) => c.body.params?.cursor)).toEqual([undefined, "same"]);
  });

  it("is narrowed by ?apps: a product left out is never asked, and a workflow that needs it is not listed", async () => {
    const { impl, calls } = sales();
    const filter = parseToolFilter(new URLSearchParams("apps=fennec"));
    const res = await listPrompts(deps({ fetchImpl: impl, filter: filter.ok ? filter.filter : null }));
    expect(res.result!.prompts.map((p) => p.name)).toEqual([]);
    expect(calls.some((c) => c.url === CORSAC)).toBe(false);
  });

  it("offers no workflow that writes on a read-only connection", async () => {
    const { impl } = sales();
    const filter = parseToolFilter(new URLSearchParams("readonly=true"));
    const names = (await listPrompts(deps({ fetchImpl: impl, filter: filter.ok ? filter.filter : null }))).result!.prompts.map((p) => p.name);
    expect(names.filter((n) => n.startsWith("codefox_"))).toEqual([]);
  });

  it("pages with nextCursor when the list is long, and refuses a cursor it did not give", async () => {
    const many = Array.from({ length: PROMPT_PAGE_SIZE + 10 }, (_, i) => ({ name: `p${i}`, description: `prompt ${i}` }));
    const { impl } = fakeFetch({ [FENNEC]: { tools: FENNEC_TOOLS }, [CORSAC]: { tools: CORSAC_TOOLS, prompts: many } });
    const d = deps({ fetchImpl: impl });
    const first = await listPrompts(d);
    expect(first.result!.prompts).toHaveLength(PROMPT_PAGE_SIZE);
    expect(first.result!.nextCursor).toEqual(expect.any(String));
    const second = await listPrompts(d, { cursor: first.result!.nextCursor });
    const all = [...first.result!.prompts, ...second.result!.prompts].map((p) => p.name);
    expect(second.result!.nextCursor).toBeUndefined();
    expect(new Set(all).size).toBe(all.length);
    expect(all.filter((n) => n.startsWith("corsac_p"))).toHaveLength(many.length);
    expect((await listPrompts(d, { cursor: "bogus" })).error?.code).toBe(-32602);
  });
});

describe("prompts/get", () => {
  it("on a job-sized set, renders an optional file step only when tools/list lists its tool", async () => {
    // Was: the prompts host computed the gateway's own tools without the job-sized cut, so a workflow
    // named foxden_write_file on a connection whose tools/list leaves it out.
    const pipeline = ["list_pipelines", "pipeline_by_stage", "forecast_by_month", "target_progress", "riskiest_deals", "get_deal_signals", "list_deals", "list_leads"];
    const { impl } = fakeFetch({ [FENNEC]: { tools: pipeline }, [CORSAC]: { tools: CORSAC_TOOLS } });
    const filter = { prefixes: new Set(["fennec"]), label: "toolset=fennec-review", only: new Map([["fennec", new Set(pipeline)]]) };
    const d = deps({ fetchImpl: impl, filter });
    const listed = (await handleSuiteMessage({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} }, d)) as { result: { tools: Array<{ name: string }> } };
    expect(listed.result.tools.map((t) => t.name)).not.toContain("foxden_write_file");
    const text = (await getPrompt(d, "foxden_weekly_pipeline_review")).result!.messages[0]!.content.text;
    expect(text).not.toContain("foxden_write_file");
    expect(text).toContain("Give the review as text.");
    // Where the listing carries it, the step is there.
    const whole = (await getPrompt(deps({ fetchImpl: impl, filter: { prefixes: new Set(["fennec"]), label: "apps=fennec" } }), "foxden_weekly_pipeline_review")).result!.messages[0]!.content.text;
    expect(whole).toContain("foxden_write_file");
  });

  it("renders a suite workflow with the person's arguments", async () => {
    const res = await getPrompt(deps({ fetchImpl: sales().impl }), "foxden_lead_to_signed_deal", { deal: "Acme renewal", template: 7 });
    const text = res.result!.messages[0]!.content.text;
    expect(res.result!.messages[0]!.role).toBe("user");
    expect(text).toMatch(/^Take the Fennec deal "Acme renewal" to a signed agreement in Corsac\./);
    expect(text).toContain("corsac_send_document (document_id, confirm)");
  });

  it("refuses a workflow this connection cannot run, naming what is missing", async () => {
    const res = await getPrompt(deps({ fetchImpl: sales().impl }), "foxden_account_briefing", { account: "Acme" });
    expect(res.error?.code).toBe(-32602);
    expect(res.error?.message).toMatch(/arctic_search_meetings.*foxden_status/);
  });

  it("forwards a product's prompt with its string arguments and passes its messages on unchanged", async () => {
    const get = vi.fn((body: Body) => ({
      resultType: "complete",
      _meta: { "io.modelcontextprotocol/serverInfo": { name: "corsac" } },
      description: "Remind every signer who is late.",
      messages: [{ role: "user", content: { type: "text", text: `Chase signers late by ${(body.params?.arguments as { days: string }).days} days.` } }],
    }));
    const { impl, calls } = fakeFetch({ [FENNEC]: { tools: FENNEC_TOOLS }, [CORSAC]: { tools: CORSAC_TOOLS, get } });
    const res = await getPrompt(deps({ fetchImpl: impl }), "corsac_chase_signatures", { days: "3", extra: { no: 1 } });
    expect(res.result).toEqual({
      description: "Remind every signer who is late.",
      messages: [{ role: "user", content: { type: "text", text: "Chase signers late by 3 days." } }],
    });
    const sent = calls.find((c) => c.method === "prompts/get")!;
    expect(sent.body.params).toMatchObject({ name: "chase_signatures", arguments: { days: "3" } });
    expect(sent.auth).toBe("Bearer jws-for-corsac");
  });
  it("answers an unknown name, and a product's own refusal, as protocol errors", async () => {
    const d = deps({ fetchImpl: sales().impl });
    expect((await getPrompt(d, "codefox_no_such_job")).error?.code).toBe(-32602);
    expect((await getPrompt(d, "admin_anything")).error?.code).toBe(-32602);
    expect((await getPrompt(d, "nounderscore")).error?.code).toBe(-32602);
    // Fennec speaks no prompts: its Method not found comes back, labelled.
    const fennec = await getPrompt(d, "fennec_anything");
    expect(fennec.error).toEqual({ code: -32601, message: "Fennec: Method not found: prompts/get" });
  });

  it("asks an older product the old way, with a fresh token, when it refuses the new revision", async () => {
    let n = 0;
    const tokens: string[] = [];
    const impl = (async (_url: string, init: RequestInit) => {
      const headers = new Headers(init.headers);
      tokens.push(headers.get("authorization") ?? "");
      if (headers.get("mcp-protocol-version") === "2026-07-28") {
        return json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Bad Request: Unsupported protocol version" } }, 400);
      }
      return json({ jsonrpc: "2.0", id: 1, result: { messages: [{ role: "user", content: { type: "text", text: "old way" } }] } });
    }) as unknown as typeof fetch;
    const d = deps({
      fetchImpl: impl,
      mint: async (app) => ({ ok: true, token: `jws-${app}-${++n}` }),
      reach: async () => ({ upstreams: [{ app: "recall", prefix: "arctic", url: ARCTIC }], skipped: [], admin: null }),
    });
    const res = await getPrompt(d, "arctic_anything");
    expect(res.result?.messages[0]?.content.text).toBe("old way");
    expect(tokens).toEqual(["Bearer jws-recall-1", "Bearer jws-recall-2"]);
  });
});
