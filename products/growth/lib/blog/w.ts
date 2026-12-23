import type { WAnswer } from "@/lib/public/w";
import { answerSiteW } from "@/lib/sites/w";

export const blogW: WAnswer = (req, rest) => answerSiteW(req, rest);
