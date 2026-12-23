import type { SeedCtx } from "./ctx";
import { seedGuides } from "./blog-guides";
import { seedPosts } from "./blog-posts";
import { seedSites } from "./blog-sites";

/** The racking guide first: the posts and the site offer it. */
export async function seedBlog(ctx: SeedCtx): Promise<void> {
  await seedGuides(ctx);
  await seedPosts(ctx);
  await seedSites(ctx);
}
