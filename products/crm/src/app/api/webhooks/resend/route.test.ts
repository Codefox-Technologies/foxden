import { beforeEach, describe, expect, it, vi } from "vitest";
import { svixSignature } from "@codefox/shared/contracts/svix";

const SECRET = vi.hoisted(() => `whsec_${Buffer.from("0123456789abcdef").toString("base64")}`);
const applied = vi.hoisted(() => [] as unknown[][]);
const state = vi.hoisted(() => ({ secret: "" as string | undefined }));
vi.mock("@/config/env", () => ({ env: () => ({ RESEND_WEBHOOK_SECRET: state.secret }) }));
vi.mock("@/db/client", () => ({ db: { transaction: (run: (tx: string) => unknown) => run("tx") } }));
vi.mock("@/modules/messaging/service", () => ({ applyEmailEvent: async (...args: unknown[]) => void applied.push(args) }));

import { POST } from "./route";

function report(type: string, data: unknown = { email_id: "re_1" }, over: Record<string, string> = {}): Promise<Response> {
  const body = JSON.stringify({ type, created_at: "2026-12-01T10:00:00.000Z", data });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const headers = { "svix-id": "msg_1", "svix-timestamp": timestamp, "svix-signature": `v1,${svixSignature("msg_1", timestamp, body, SECRET)}`, ...over };
  return POST(new Request("https://crm.test/api/webhooks/resend", { method: "POST", headers, body }));
}

beforeEach(() => {
  applied.length = 0;
  state.secret = SECRET;
});

describe("Resend's reports", () => {
  it.each(["delivered", "opened", "clicked", "bounced"])("%s reaches the message it is about", async (word) => {
    expect((await report(`email.${word}`)).status).toBe(200);
    expect(applied).toEqual([["tx", "re_1", `email.${word}`, new Date("2026-12-01T10:00:00.000Z")]]);
  });

  it("what Fennec does not keep is acknowledged and changes nothing", async () => {
    for (const type of ["email.complained", "email.sent", "email.delivery_delayed", "domain.updated"]) expect((await report(type)).ok).toBe(true);
    expect((await report("email.opened", {})).ok).toBe(true);
    expect(applied).toEqual([]);
  });

  it("a forged or replayed report is refused, and with no secret nothing is taken", async () => {
    expect((await report("email.opened", undefined, { "svix-signature": "v1,Zm9yZ2Vk" })).status).toBe(401);
    expect((await report("email.opened", undefined, { "svix-timestamp": "1700000000" })).status).toBe(401);
    state.secret = undefined;
    expect((await report("email.opened")).status).toBe(503);
    expect(applied).toEqual([]);
  });
});
