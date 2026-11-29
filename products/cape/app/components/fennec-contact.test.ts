import { isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { contactView, fennecRecordUrl, offerContact } from "@/lib/fennec/contact-view";
import FennecContact from "./FennecContact";

/**
 * Bastian: an inbound call says who is calling from Fennec, with a link to the record to read before answering.
 * Three states on the ringing card and the call: known (name, record, stage, owner, link), not in Fennec, and no
 * answer (Fennec down, slow or not paired), which draws nothing so the card is exactly as before.
 */
const env = {};
const jane = { contactId: "ct_jane", name: "Jane Mokoena", company: "Acme", url: "https://crm.example.com/leads/ld_1",
  record: { kind: "lead" as const, id: "ld_1", label: "Lead", stage: "Contacted", ownerName: "Hugo" } };
/** The text the component draws and its links, walked from its element tree (it and Chip use no hooks). */
function walk(node: ReactNode, links: { href: unknown; target: unknown }[]): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(n => walk(n, links)).join("");
  if (!isValidElement(node)) return "";
  const { type, props } = node as ReactElement<{ children?: ReactNode; href?: string; target?: string }>;
  if (typeof type === "function") return walk((type as (p: unknown) => ReactNode)(props), links);
  if (type === "a") links.push({ href: props.href, target: props.target });
  return walk(props.children, links) + " ";
}
const html = (matches: Parameters<typeof offerContact>[0]) => {
  const links: { href: unknown; target: unknown }[] = [];
  const text = walk(FennecContact({ contact: offerContact(matches, env) }), links).replace(/\s+/g, " ").trim();
  return { text, links };
};

describe("the record's link", () => {
  it("opens the opportunity, the lead, else the contact, on the configured origin", () => {
    expect(fennecRecordUrl("https://crm.example.com/", { contactId: "ct_1", record: { kind: "deal", id: "dl_1" } })).toBe("https://crm.example.com/deals/dl_1");
    expect(fennecRecordUrl("https://fennec.acme.test", { contactId: "ct_1", record: { kind: "lead", id: "ld 1" } })).toBe("https://fennec.acme.test/leads/ld%201");
    expect(fennecRecordUrl("https://crm.example.com", { contactId: "ct_1", record: null })).toBe("https://crm.example.com/contacts/ct_1");
    expect(fennecRecordUrl("https://crm.example.com", { contactId: "ct_1" })).toBe("https://crm.example.com/contacts/ct_1");
  });
});

describe("the caller on an offer", () => {
  it("known: the name, the record's word and stage, the owner, and the link in Fennec's window", () => {
    expect(contactView([jane], env)?.people[0]).toMatchObject({ kind: "Lead", stage: "Contacted", owner: "Hugo", url: jane.url });
    const out = html([jane]);
    expect(out.text).toContain("Jane Mokoena");
    expect(out.text).toContain("Lead · Contacted");
    expect(out.text).toContain("Owner Hugo");
    expect(out.links).toEqual([{ href: "https://crm.example.com/leads/ld_1", target: "fennec-contact" }]);
  });

  it("a row cached before Fennec sent the record still names the caller, without a stage", () => {
    const { record: _record, ...old } = jane;
    expect(contactView([old], env)?.people[0]).toMatchObject({ name: "Jane Mokoena", kind: null, stage: null, owner: null });
    expect(html([old]).text).not.toContain("Owner");
  });

  it("unknown: Fennec answered nobody, so the card says the caller is not in Fennec", () => {
    expect(offerContact([], env)).toEqual({ people: [] });
    expect(html([]).text).toBe("Not in Fennec");
  });

  it("Fennec down, slow or not paired: no answer draws nothing, the number stays", () => {
    expect(offerContact(null, env)).toBeNull();
    expect(html(null)).toEqual({ text: "", links: [] });
  });
});
