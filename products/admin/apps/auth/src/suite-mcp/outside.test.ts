import { beforeEach, expect, it, vi } from "vitest";
import type { GatewayDeps } from "./types";

vi.mock("@/db/client", () => ({ db: {} }));
const { callTool } = await import("./call");
const { reachesOutside } = await import("./outside");

const waits = (name: string, args: Record<string, unknown> = {}) => reachesOutside(name, args) !== null;

it("keeps what lets somebody in, emails by itself or opens something again, and nothing beside it", () => {
  expect(waits("admin_invite_person", { email: "a@example.com" })).toBe(true);
  expect(waits("fennec_invite_member", { email: "a@example.com" })).toBe(true);
  expect(waits("admin_set_sign_in_settings", { domain: "example.com" })).toBe(true);
  expect(waits("admin_set_sign_in_settings", { google: false, joinByDomain: false })).toBe(false);
  for (const args of [{ op: "domain-set" }, { op: "suite-set", fields: { "fact:ALLOWED_EMAIL_DOMAINS": "example.com" } }, { op: "config-set", fields: { product: "management", key: "SIGNIN_ALLOWED_DOMAINS" } }, { op: "config-set", fields: { key: "ALLOWED_EMAIL_DOMAINS" } }]) {
    expect(waits("admin_run_server_operation", args), JSON.stringify(args)).toBe(true);
  }
  for (const args of [{ op: "backup-run" }, { op: "config-set", fields: { key: "BACKUP_KEEP_DAYS" } }]) expect(waits("admin_run_server_operation", args), args.op).toBe(false);

  expect(waits("fennec_save_automation", { name: "x", trigger: "contact_created", actions: [{ type: "notify" }, { type: "send_email", templateSlug: "hello" }] })).toBe(true);
  expect(waits("fennec_save_automation", { id: "rul_1", enabled: true })).toBe(true);
  expect(waits("fennec_save_automation", { id: "rul_1", enabled: false })).toBe(false);
  expect(waits("fennec_save_automation", { name: "x", trigger: "contact_created", actions: [{ type: "create_task" }] })).toBe(false);
  expect(waits("fennec_save_template", { id: "tpl_1", bodyHtml: "<p>Hello</p>" })).toBe(true);
  expect(waits("fennec_save_template", { id: "tpl_1", name: "Hello" })).toBe(false);

  expect(waits("pampas_update_share_settings", { formId: "f", removePassword: true })).toBe(true);
  expect(waits("pampas_update_share_settings", { formId: "f", testMode: true })).toBe(false);
  expect(waits("culpeo_set_ai_policy", { mode: "auto" })).toBe(true);
  expect(waits("culpeo_set_ai_policy", { mode: "off" })).toBe(false);
});

const made: string[] = [];
const kept: string[] = [];
const library = (room: unknown): GatewayDeps => ({
  reach: async () => ({ upstreams: [{ app: "library", prefix: "library", url: "https://library/api/suite/tools" }], skipped: [], admin: null }),
  mint: async () => ({ ok: true, token: "t" }),
  fetchImpl: (async (_url: string, init: { body: string }) => {
    const { params } = JSON.parse(init.body) as { params: { name: string } };
    if (params.name === "read_room") return Response.json({ result: room });
    made.push(params.name);
    return Response.json({ result: { content: [{ type: "text", text: "Added." }] } });
  }) as unknown as typeof fetch,
  waiting: { on: async () => true, keep: async (call: { tool: string }) => ({ id: `hld_${kept.push(call.tool)}`, again: false }), list: async () => [], url: "https://admin/waiting" },
}) as unknown as GatewayDeps;
const says = (reachable: unknown) => ({ content: [{ type: "text", text: JSON.stringify({ room: { id: "rom_1", reachable } }) }] });
const add = (room: unknown) => callTool("library_add_room_items", { room: "rom_1", pages: [{ page_id: "pge_1" }], idempotency_key: "k" }, library(room), Date.now);

beforeEach(() => {
  made.length = 0;
  kept.length = 0;
});

it("changes a room nobody can open yet at once, and one that is open only after a person says so", async () => {
  await add(says(false));
  expect([made, kept]).toEqual([["add_room_items"], []]);
  for (const room of [says(true), says(undefined), { isError: true, content: [{ type: "text", text: "Not found." }] }]) {
    expect(await add(room)).toMatchObject({ structuredContent: { sent: false, waiting: true } });
  }
  expect(made).toEqual(["add_room_items"]);
  expect(kept).toHaveLength(3);
});
