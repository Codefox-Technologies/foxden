import type { Tool } from "./kit";
import { blogPostTools } from "./blog-posts";
import { guideTools } from "./guides";
import { siteTools } from "./sites";

export const blogTools: readonly Tool[] = [...blogPostTools, ...guideTools, ...siteTools];
