import { describe, expect, it } from "vitest";
import { readDefinition } from "./definition";
import { SAMPLE_CONTACT, webhookData } from "./webhook-body";
import { describeEffects, plainNames, stepWords } from "./words";

const contact = { ...SAMPLE_CONTACT, attributes: { plan_status: "trial", secret_note: "keep" } };

describe("what a Webhook step sends", () => {
  it("the journey, the step and the contact's id, with only the parts it names", () => {
    const step = { id: "stp_aaaaaaaaaaaa", label: "Warehouse scheduling", send: [] as never[], attribute_keys: [] as string[] };
    expect(webhookData(step, { id: "jny_1", name: "Deal reached survey", version: 2 }, contact)).toEqual({
      journey: { id: "jny_1", name: "Deal reached survey", version: 2 },
      step: { id: "stp_aaaaaaaaaaaa", label: "Warehouse scheduling" },
      contact: { id: SAMPLE_CONTACT.id },
    });
    const all = webhookData({ ...step, send: ["email", "name", "company", "tags", "fennec_id"], attribute_keys: ["plan_status", "missing"] }, { id: "jny_1", name: "J", version: 1 }, contact).contact;
    expect(all).toEqual({
      id: SAMPLE_CONTACT.id,
      email: "sam@example.com",
      first_name: "Sam",
      last_name: "Sample",
      company: "Sample Trading",
      tags: ["trade"],
      fennec_id: "ctc_sample000001",
      attributes: { plan_status: "trial", missing: null },
    });
  });

  it("reads, refuses a part it does not know, and says what it sends and where", () => {
    const base = { topic_id: "top_newsletter", sender_id: "snd_a", time_zone: "Europe/London", trigger: { kind: "topic_joined", topic_id: "top_newsletter" } };
    expect(readDefinition({ ...base, steps: [{ kind: "webhook", destination_id: "dst_1", send: ["phone"] }] })).toEqual({ error: "Step 1: send names email, name, company, tags, fennec_id." });
    const read = readDefinition({ ...base, steps: [{ kind: "webhook", destination_id: "dst_1", send: ["company", "email"], attribute_keys: ["plan_status"] }] });
    if ("error" in read) throw new Error(read.error);
    const s = read.definition.steps[0]!;
    expect(s).toMatchObject({ kind: "webhook", label: "Webhook", send: ["email", "company"], attribute_keys: ["plan_status"] });
    const names = { ...plainNames(read.definition, { dst_1: "Warehouse scheduling" }), destinationHost: () => "n8n.larkmoor.example" };
    expect(stepWords(s, names)).toBe("Webhook to Warehouse scheduling: email, company and plan_status");
    expect(describeEffects(read.definition, names)).toEqual(["Sends each person's email, company and plan_status to Warehouse scheduling (n8n.larkmoor.example), signed"]);
  });
});
