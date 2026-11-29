/**
 * A minimal instruction-document writer, shared by the TwiML and TeXML
 * renderers (moved out of `lib/driver/twilio/twiml.ts` in Telnyx slice 2;
 * byte-identical output). TeXML is Twilio-shaped XML, so the escaping rules
 * below are the same for both.
 *
 * Deliberately not a template string. Every value that reaches an attribute
 * here is provider- or operator-supplied — a participant label carrying our
 * `leg_` id, a client's greeting text, a callback URL with a token in its query
 * — and a `&` in a URL or a quote in a greeting is enough to produce a document
 * Twilio parses differently from the one we meant. XML escaping is the whole
 * job, so it is done once, in one place, rather than at each call site.
 */

/**
 * Escape for an attribute value or text node.
 *
 * `&` first, or the ampersands introduced by the later replacements would be
 * escaped a second time. Both quote forms are escaped so the same function is
 * safe in either attribute style; `<` and `>` so text cannot open an element.
 */
export function escapeXml(value: string): string {
  // OB-8 / 9L A10: reject invalid identity, URL or notice content; rewriting
  // it silently would describe a different instruction from the approved one.
  for (const char of value) {
    const cp = char.codePointAt(0)!;
    if (!(cp === 9 || cp === 10 || cp === 13 ||
      (cp >= 0x20 && cp <= 0xd7ff) || (cp >= 0xe000 && cp <= 0xfffd) ||
      (cp >= 0x10000 && cp <= 0x10ffff))) throw new Error("Invalid XML 1.0 character");
  }
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Display-prose helper only; instruction nodes use strict escapeXml instead. */
export function xmlSafeText(value: string): string {
  return escapeXml(Array.from(value).filter((char) => {
    const cp = char.codePointAt(0)!;
    return cp === 9 || cp === 10 || cp === 13 ||
      (cp >= 0x20 && cp <= 0xd7ff) || (cp >= 0xe000 && cp <= 0xfffd) ||
      (cp >= 0x10000 && cp <= 0x10ffff);
  }).join(""));
}

export type Attributes = Record<string, string | number | boolean | undefined>;

function attrs(a: Attributes): string {
  return Object.entries(a)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => ` ${k}="${escapeXml(String(v))}"`)
    .join("");
}

export interface TwimlNode {
  render(): string;
}

export function element(name: string, a: Attributes, children: Array<TwimlNode | string> = []): TwimlNode {
  return {
    render() {
      if (children.length === 0) return `<${name}${attrs(a)}/>`;
      const inner = children.map((c) => (typeof c === "string" ? escapeXml(c) : c.render())).join("");
      return `<${name}${attrs(a)}>${inner}</${name}>`;
    },
  };
}

export function document(children: TwimlNode[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${children.map((c) => c.render()).join("")}</Response>`;
}

