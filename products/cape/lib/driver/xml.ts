/**
 * Shared by the TwiML and TeXML renderers. Deliberately not a template string: a `&` in a URL or a quote in a
 * greeting would make the provider parse a different document from the one we meant.
 */

/** `&` first, or the ampersands the later replacements introduce would be escaped again. */
export function escapeXml(value: string): string {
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

