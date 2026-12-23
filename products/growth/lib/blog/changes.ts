import { stable } from "@/lib/campaigns/fingerprint";
import { POST_BLOCK_KINDS, type PostDocument } from "./document";

const LABEL: Readonly<Record<string, string>> = Object.fromEntries(POST_BLOCK_KINDS.map((k) => [k.type, k.label]));
const HEAD_PARTS = [
  ["headline", "The headline"],
  ["standfirst", "The line under it"],
  ["cover", "The cover picture"],
  ["byline", "The byline"],
  ["categoryIds", "Its categories"],
] as const;

const same = (a: unknown, b: unknown) => stable(a) === stable(b);

export function postChanges(before: PostDocument | null, after: PostDocument): string[] {
  if (!before) return ["The whole post, for the first time"];
  const out: string[] = [];
  for (const [key, words] of HEAD_PARTS) if (!same(before.head[key], after.head[key])) out.push(`${words} changed`);
  const was = new Map(before.blocks.map((b) => [b.id, b]));
  const now = new Map(after.blocks.map((b) => [b.id, b]));
  const label = (type: string) => LABEL[type] ?? "A block";
  for (const b of after.blocks) {
    const old = was.get(b.id);
    if (!old) out.push(`${label(b.type)} added`);
    else if (!same(old, b)) out.push(`${label(b.type)} changed`);
  }
  for (const b of before.blocks) if (!now.has(b.id)) out.push(`${label(b.type)} taken out`);
  const order = (from: PostDocument, keep: Map<string, unknown>) => from.blocks.map((b) => b.id).filter((id) => keep.has(id)).join(",");
  if (order(before, now) !== order(after, was)) out.push("Blocks moved");
  if (!same(before.settings, after.settings)) out.push("Search and sharing changed");
  return out;
}
