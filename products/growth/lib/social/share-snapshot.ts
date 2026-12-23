import { createHash } from "node:crypto";
import type { SharedPost } from "@/lib/db/schema/social";
import type { Rendition } from "./networks/types";
import { checkPost, type PostView } from "./posts";

/**
 * The post's name, notes, people and every id but the accounts' and pictures' stay inside. A rendition is rebuilt
 * field by field, so a new field is never shown until it is added here.
 */

const picture = (i: Rendition["images"][number]) => ({ imageId: i.imageId, alt: i.alt, width: i.width, height: i.height, type: i.type });

function visible(r: Rendition): Rendition {
  return {
    network: r.network,
    text: r.text,
    title: r.title ?? null,
    images: r.images.map(picture),
    ...(r.parts?.length ? { parts: r.parts.map((x) => ({ text: x.text, images: x.images.map(picture) })) } : {}),
    card: r.card ? { url: r.card.url, title: r.card.title, description: r.card.description, image: r.card.image } : null,
    comment: r.comment ? { text: r.comment.text } : null,
    video: r.video
      ? { videoId: r.video.videoId, bytes: 0, durationMs: r.video.durationMs, width: r.video.width, height: r.video.height, alt: r.video.alt, coverImageId: r.video.coverImageId, coverAtMs: null, way: r.video.way, short: r.video.short }
      : null,
    // The title its readers will see; its file's name and print stay inside.
    ...(r.document ? { document: { documentId: r.document.documentId, title: r.document.title, pages: r.document.pages, name: "", bytes: 0, sha256: "" } } : {}),
    ...(r.replies ? { replies: r.replies } : {}),
    link: null,
    langs: [],
  };
}

export function snapshotOf(post: PostView): SharedPost {
  const frozen = (post.frozen ?? null) as Record<string, Rendition> | null;
  const current = frozen ? null : checkPost(post).targets;
  const accounts = post.accounts.flatMap((a) => {
    const rendition = frozen ? frozen[a.id] : current!.find((t) => t.account.id === a.id)?.rendered.rendition;
    if (!rendition) return [];
    return [{ id: a.id, network: a.network, networkLabel: a.networkLabel, handle: a.handle, displayName: a.displayName, company: (a.whose ?? "company") === "company", practice: !!a.practice, rendition: visible(rendition) }];
  });
  const names = new Map<string, string>();
  for (const m of [...post.media, ...post.thread.flatMap((x) => x.media)]) if (m.name) names.set(m.imageId, m.name);
  for (const [id, path] of Object.entries(post.covers)) names.set(id, path.slice(path.lastIndexOf("/") + 1));
  const used = new Set(accounts.flatMap((a) => [...a.rendition.images.map((i) => i.imageId), ...(a.rendition.parts ?? []).flatMap((x) => x.images.map((i) => i.imageId)), ...(a.rendition.video?.coverImageId ? [a.rendition.video.coverImageId] : [])]));
  const publishAt = post.publishAt?.toISOString() ?? null;
  const print = createHash("sha256")
    .update(JSON.stringify([publishAt, accounts.map((a) => [a.id, a.rendition])]))
    .digest("hex")
    .slice(0, 32);
  return { publishAt, print, accounts, pictures: Object.fromEntries([...names].filter(([id]) => used.has(id))) };
}
