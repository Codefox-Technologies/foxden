import { parseDocument, DomUtils } from "htmlparser2";
import { isTag, type Element } from "domhandler";

export type PhotoPerson = { id: string; name: string; email: string | null };
export type PhotoCandidate = { contactId: string; pageUrl: string; imageUrl: string; matchedName: string; method: string };
export const normalizeName = (name: string) => name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
export function personName(name: string): boolean {
  const words = normalizeName(name).split(" ");
  return words.length >= 2 && words.length <= 8 && !/\b(owner|director|manager|operations|chief|officer|president|switchboard|finance|head|ceo|cfo|founder)\b/.test(words.join(" "));
}
export function httpUrl(raw: string | undefined, base: string): string | null {
  try {
    const url = new URL(raw ?? "", base);
    if (!raw || !/^https?:$/.test(url.protocol) || url.username || url.password) return null;
    url.hash = "";
    return url.href;
  } catch { return null; }
}
export const sameSite = (a: string, b: string) => new URL(a).hostname.replace(/^www\./, "") === new URL(b).hostname.replace(/^www\./, "");
const elements = (root: Parameters<typeof DomUtils.findAll>[1]) => DomUtils.findAll(isTag, root);
const imageRef = (image: Element) => image.attribs["data-src"] || image.attribs["data-lazy-src"] || image.attribs.src;

/** Match text identity on the employer's site. Ambiguous portraits stay unassigned. */
export function parsePhotoPage(html: string, pageUrl: string, people: PhotoPerson[]) {
  const doc = parseDocument(html);
  const nodes = elements(doc.children);
  const candidates: PhotoCandidate[] = [];
  const links: string[] = [];
  const forbidden = nodes.some((n) => n.name === "meta" && /^(robots|fennecbrandkit)$/i.test(n.attribs.name ?? "") && /noimageindex|noindex|none/i.test(n.attribs.content ?? ""));
  if (forbidden) return { candidates, links };
  const eligible = people.filter((p) => personName(p.name) && people.filter((q) => normalizeName(q.name) === normalizeName(p.name)).length === 1);
  const add = (person: PhotoPerson, raw: string | undefined, method: string) => {
    const imageUrl = httpUrl(raw, pageUrl);
    if (!imageUrl || /(?:logo|favicon|placeholder|default-avatar|icon)[_./-]/i.test(new URL(imageUrl).pathname)) return;
    candidates.push({ contactId: person.id, pageUrl, imageUrl, matchedName: person.name, method });
  };
  for (const node of nodes) {
    if (node.name === "a") {
      const href = httpUrl(node.attribs.href, pageUrl);
      const label = normalizeName(DomUtils.textContent(node));
      if (href && sameSite(href, pageUrl) && (/\b(about|team|leadership|management|people|founder|executives)\b/.test(normalizeName(new URL(href).pathname) + " " + label) || eligible.some((p) => label === normalizeName(p.name)))) links.push(href);
    }
    if (node.name === "script" && node.attribs.type === "application/ld+json") {
      try {
        const walk = (value: unknown, depth = 0) => {
          if (!value || typeof value !== "object" || depth > 12) return;
          if (Array.isArray(value)) { value.forEach((v) => walk(v, depth + 1)); return; }
          const v = value as Record<string, unknown>;
          if ([v["@type"]].flat().includes("Person") && typeof v.name === "string") {
            const person = eligible.find((p) => normalizeName(p.name) === normalizeName(String(v.name)));
            const email = typeof v.email === "string" ? v.email.replace(/^mailto:/, "").toLowerCase() : null;
            const picture = typeof v.image === "string" ? v.image : (v.image && typeof v.image === "object" ? (v.image as Record<string, unknown>).url : undefined);
            if (person && (!email || !person.email || email === person.email.toLowerCase()) && typeof picture === "string") add(person, picture, "structured-person");
          }
          Object.values(v).forEach((child) => walk(child, depth + 1));
        };
        walk(JSON.parse(DomUtils.textContent(node)));
      } catch { /* Invalid structured data is not evidence. */ }
    }
    if (node.name === "img") {
      const alt = normalizeName(node.attribs.alt ?? "").replace(/^(photo|portrait|headshot)( of)? /, "").replace(/ (photo|portrait|headshot)$/, "");
      const person = eligible.find((p) => normalizeName(p.name) === alt);
      if (person) add(person, imageRef(node), "named-image");
    }
    if (/^h[1-6]$|^strong$/.test(node.name)) {
      const person = eligible.find((p) => normalizeName(p.name) === normalizeName(DomUtils.textContent(node)));
      if (!person) continue;
      let parent = node.parent;
      for (let depth = 0; parent && isTag(parent) && depth < 3; depth++, parent = parent.parent) {
        const text = DomUtils.textContent(parent);
        const images = elements(parent.children).filter((n) => n.name === "img");
        if (text.length > 500 || images.length > 1) break;
        if (images.length === 1) {
          // A neighbouring person's explicit alt overrides a nearby heading.
          const alt = normalizeName(images[0]!.attribs.alt ?? "");
          if (!alt || alt === normalizeName(person.name)) add(person, imageRef(images[0]!), "named-card");
          break;
        }
      }
    }
  }
  return { candidates, links: [...new Set(links)] };
}
export function uniquePhotos(candidates: PhotoCandidate[]): PhotoCandidate[] {
  const ids = [...new Set(candidates.map((c) => c.contactId))];
  return ids.flatMap((id) => {
    const matches = candidates.filter((c) => c.contactId === id);
    const urls = new Set(matches.map((c) => c.imageUrl));
    if (urls.size !== 1 || candidates.some((c) => c.contactId !== id && c.imageUrl === matches[0]!.imageUrl)) return [];
    return [matches[0]!];
  });
}
