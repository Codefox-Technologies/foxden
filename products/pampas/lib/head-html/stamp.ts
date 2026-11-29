import { parseFragment, serialize, type DefaultTreeAdapterTypes } from "parse5";

export const HEAD_HTML_MAX_BYTES = 32_768;

export function headHtmlWithinLimit(html: string): boolean {
  return new TextEncoder().encode(html).byteLength <= HEAD_HTML_MAX_BYTES;
}

function stampNode(node: DefaultTreeAdapterTypes.Node, nonce: string): void {
  if ("attrs" in node && node.tagName === "script") {
    const existing = node.attrs.find((attribute) => attribute.name === "nonce");
    if (existing) existing.value = nonce;
    else node.attrs.push({ name: "nonce", value: nonce });
  }
  if ("childNodes" in node) {
    for (const child of node.childNodes) stampNode(child, nonce);
  }
  if ("content" in node) stampNode(node.content, nonce);
}

export function stampScriptNonces(html: string, nonce: string): string {
  const fragment = parseFragment(html);
  stampNode(fragment, nonce);
  return serialize(fragment);
}
