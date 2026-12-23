import type { AreaWords } from "@/lib/audit/words";
import { postWords } from "@/lib/blog/activity-words";
import { guideWords } from "@/lib/guides/activity-words";
import { siteWords } from "@/lib/sites/activity-words";

export const blogWords: AreaWords = { ...postWords, ...guideWords, ...siteWords };
