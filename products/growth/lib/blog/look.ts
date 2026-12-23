import { z } from "zod/v3";
import { isSafeHref, OWN_IMAGE } from "@/lib/design/document";
import { ACCENT_IDS, BACKGROUND_IDS, type AccentId, type BackgroundId } from "@/lib/design/palette";

/** Client-safe. */

const objectOrEmpty = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const ownImage = z
  .string()
  .max(2000)
  .refine((s) => s === "" || OWN_IMAGE.test(s), "own_image")
  .default("");

export const BLOG_LOOK_LIMITS = { footerWords: 300, href: 2000 } as const;

export const blogLookSchema = z.object({
  language: z
    .string()
    .regex(/^[a-z]{2,3}(-[A-Z]{2})?$/, "bad_language")
    .default("en"),
  background: z.enum(BACKGROUND_IDS as [BackgroundId, ...BackgroundId[]]).default("white"),
  accent: z.enum(ACCENT_IDS as [AccentId, ...AccentId[]]).default("brand"),
  type: z.enum(["sans", "serif"]).default("sans"),
  header: z.preprocess(objectOrEmpty, z.object({ show: z.boolean().default(true) })),
  footer: z.preprocess(
    objectOrEmpty,
    z.object({
      words: z.string().trim().max(BLOG_LOOK_LIMITS.footerWords).default(""),
      privacyUrl: z
        .string()
        .trim()
        .max(BLOG_LOOK_LIMITS.href)
        .refine((u) => u === "" || (isSafeHref(u) && /^https:/i.test(u)), "privacy_link")
        .default(""),
      address: z.boolean().default(false),
    }),
  ),
  image: ownImage,
  icon: ownImage,
  index: z.boolean().default(true),
  feed: z.enum(["full", "summary"]).default("full"),
});

export type BlogLook = z.infer<typeof blogLookSchema>;

export const defaultBlogLook = (): BlogLook => blogLookSchema.parse({});

export function readBlogLook(input: unknown): BlogLook | { error: string } {
  const parsed = blogLookSchema.safeParse(objectOrEmpty(input));
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0]!;
  const at = issue.path.join(".");
  if (issue.message === "privacy_link") return { error: "The link to your privacy notice must be an https address." };
  if (issue.message === "bad_language") return { error: 'The blog\'s language is a short code such as "en" or "en-GB".' };
  if (issue.message === "own_image") return { error: "The blog's link card picture and tab icon must be pictures from your image library." };
  if (issue.code === "too_big") return { error: `The footer's words are too long: at most ${BLOG_LOOK_LIMITS.footerWords} characters.` };
  if (issue.code === "invalid_enum_value") return { error: `The blog's ${at} is one of: ${issue.options.join(", ")}.` };
  return { error: `The blog's look is not written the way it is read (${at}): ${issue.message}.` };
}
