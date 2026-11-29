import { describe, expect, it } from "vitest";
import { buildInboundPlan, openInboundPlan, sealInboundPlan, type PlanInput } from "./inbound";
import { renderInboundDocument } from "@/lib/driver/twilio/render";
const input: PlanInput = { interactionId: "int_a", mediaSessionId: "med_a", legId: "leg_a", admissionId: "adm_a",
  operationId: "opr_a", commandId: "cmd_a", routingGeneration: 1, planRevision: 1,
  baseUrl: "https://calls.test.invalid", maxLegSeconds: 120, actionToken: "secret-token" };

describe("9N immutable inbound plan", () => {
  it("refuses unbounded pre-join verbs rather than under-bounding the deadline", () => {
    expect(() => buildInboundPlan({ ...input, prejoin: [{ kind: "say", text: "unbounded" }] })).toThrow();
    expect(() => buildInboundPlan({ ...input, prejoin: [{ kind: "pause" }] })).toThrow();
  });
  it("0094: a caller waits to the ringback when the plan says so, to the provider's hold music otherwise; the seal keeps it", () => {
    const ringing = buildInboundPlan({ ...input, waitAudio: "ringback" });
    expect(ringing.dial.waitAudio).toBe("ringback");
    expect(renderInboundDocument(ringing)).toMatch(/waitUrl="[^"]*\/api\/voice\/twilio\/ringback\?v=[0-9a-f]+" waitMethod="GET"/);
    expect(renderInboundDocument(buildInboundPlan(input))).not.toContain("waitUrl");
    expect("waitAudio" in buildInboundPlan(input).dial).toBe(false);
    expect(openInboundPlan(sealInboundPlan(ringing, "x".repeat(32)), "x".repeat(32)).dial.waitAudio).toBe("ringback");
    expect(() => buildInboundPlan({ ...input, waitAudio: "music" as "ringback" })).toThrow();
  });
  it("sums every bounded prefix verb, and today's prefix is empty", () => {
    expect(buildInboundPlan(input).prejoinBoundSeconds).toBe(0);
    expect(buildInboundPlan({ ...input, prejoin: [{ kind: "pause", seconds: 2 }, { kind: "pause", seconds: 3 }] }).prejoinBoundSeconds).toBe(5);
  });
  it("renders only committed inputs, unaffected by later context changes", () => {
    const ctx = { ...input };
    const plan = buildInboundPlan(ctx);
    const before = renderInboundDocument(plan);
    ctx.baseUrl = "https://changed.test.invalid";
    ctx.maxLegSeconds = 30;
    expect(renderInboundDocument(plan)).toBe(before);
    expect(renderInboundDocument({ ...plan, dial: { ...plan.dial, timeLimit: 60 } })).not.toBe(before);
  });
  it("keeps complete action authorization encrypted and detects tampering", () => {
    const secret = "test-only-plan-key".repeat(3);
    const plan = buildInboundPlan(input);
    const sealed = sealInboundPlan(plan, secret);
    expect(JSON.stringify(sealed)).not.toContain(input.actionToken);
    expect(renderInboundDocument(openInboundPlan(sealed, secret))).toBe(renderInboundDocument(plan));
    expect(() => openInboundPlan(sealed, "different-key".repeat(3))).toThrow();
    const ciphertext = Buffer.from(sealed.ciphertext, "base64");
    ciphertext[0] ^= 1;
    expect(() => openInboundPlan({ ...sealed, ciphertext: ciphertext.toString("base64") }, secret)).toThrow();
  });
});
