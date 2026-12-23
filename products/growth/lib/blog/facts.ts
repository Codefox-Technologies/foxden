import { pampasOrigin } from "@/lib/forms/pampas-link";
import { inArray } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { images } from "@/lib/db/schema";
import { OWN_IMAGE } from "@/lib/design/document";
import { imagePath } from "@/lib/design/images";
import { confirmationCanGo } from "@/lib/forms/signup";
import { formFacts, formIdsOf, guideFacts, guideIdsOf, pageOrigin } from "@/lib/pages/findings";
import type { PageBlock } from "@/lib/pages/document";
import { ensureBlog } from "./blog";
import { categoryFacts } from "./categories";
import { checkPost, type PostDocument, type PostFacts } from "./document";

/** Read fresh before anything goes live. */
export async function postFacts(db: Db, doc: PostDocument): Promise<PostFacts> {
  const blog = await ensureBlog(db);
  const srcs = [doc.head.cover.src, doc.settings.image, ...doc.blocks.flatMap((b) => (b.type === "image" ? [b.src] : []))].filter((s) => OWN_IMAGE.test(s));
  const names = [...new Set(srcs)].map((s) => s.slice("/api/public/images/".length));
  const [forms, guides, canGo, at, categories, sizes] = await Promise.all([
    formFacts(db, formIdsOf(doc)),
    guideFacts(db, guideIdsOf({ blocks: doc.blocks as PageBlock[] })),
    confirmationCanGo(db),
    pageOrigin(db, blog.domainId),
    categoryFacts(db),
    names.length ? db.select({ name: images.name, width: images.width, height: images.height }).from(images).where(inArray(images.name, names)) : Promise.resolve([]),
  ]);
  return {
    forms: new Map(forms.map((f) => [f.id, f])),
    guides: new Map(guides.map((g) => [g.id, g])),
    confirmationCanGo: canGo,
    pampasOrigin: pampasOrigin(),
    pageOrigin: at.origin,
    domainNotReady: at.domain && at.domain.state !== "ready" ? at.domain.host : null,
    categories,
    images: new Map(sizes.map((r) => [imagePath(r.name), { width: r.width, height: r.height }])),
    privacyLink: Boolean(blog.look.footer.privacyUrl),
  };
}

export async function checkPostNow(db: Db, input: unknown) {
  const read = checkPost(input);
  if (!read.document) return read;
  return checkPost(read.document, { facts: await postFacts(db, read.document) });
}
