import { createHash } from "node:crypto";
import { stable } from "@/lib/campaigns/fingerprint";
import type { PostDocument } from "./document";

/** A person's Publish and Schedule carry the one the editor drew, and it is taken again under the post's lock. */
export function postFingerprint(post: { draft: PostDocument; slug: string }): string {
  return createHash("sha256").update(stable({ draft: post.draft, slug: post.slug })).digest("base64url").slice(0, 22);
}

/** Whatever order their keys were written in. */
export const samePost = (a: PostDocument, b: PostDocument): boolean => stable(a) === stable(b);

/** Taken again under the blog's lock. */
export function blogChangeFingerprint(change: { id: string; change: unknown }, blogNow: unknown, categoryNow: unknown = null): string {
  return createHash("sha256").update(stable({ id: change.id, change: change.change, blog: blogNow, category: categoryNow })).digest("base64url").slice(0, 22);
}
