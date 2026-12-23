import type { AreaWords } from "@/lib/audit/words";
import { languageLabel } from "@/lib/languages/codes";

const versionOf = (meta: Record<string, unknown>): string => (typeof meta.version === "number" ? String(meta.version) : "?");
const fieldsOf = (meta: Record<string, unknown>): string[] => (typeof meta.fields === "string" ? meta.fields.split(",").filter(Boolean) : []);

export const postWords: AreaWords = {
  "blog.made": () => "made the blog",
  "blog.updated": ({ meta }) => (fieldsOf(meta).includes("address") ? "chose the blog's address" : "changed the blog's settings"),
  "blog.change_asked": ({ meta }) => (fieldsOf(meta).includes("archived") ? "asked to archive a blog category; it waits for a person" : "asked to change what the blog's readers see; it waits for a person"),
  "blog.change_released": () => "released a change to the blog that a tool asked for",
  "blog.change_sent_back": () => "sent back a change to the blog that a tool asked for, with a reason",
  "blog_category.created": () => "made a blog category",
  "blog_category.updated": ({ meta }) => {
    const f = fieldsOf(meta);
    if (f.length === 1 && f[0] === "inMenu") return "changed whether a blog category is in the menu";
    if (f.length === 1 && f[0] === "position") return "moved a blog category in the menu";
    return f.includes("name") ? "renamed a blog category" : "changed a blog category";
  },
  "blog_category.moved": () => "put the blog's categories in a new order",
  "blog_category.archived": () => "archived a blog category",
  "blog_category.restored": () => "brought back an archived blog category",
  "blog_post.created": ({ meta }) => (meta.from === "copy" ? "copied a blog post" : meta.from === "studio" ? "made a blog post from a studio draft" : "made a blog post"),
  "blog_post.translation_made": ({ meta }) => `made a blog post's ${typeof meta.language === "string" ? languageLabel(meta.language).replace(/ \(.*\)$/, "") : "other language's"} translation${meta.from === "studio" ? " from the studio's draft" : ""}`,
  "blog_post.updated": ({ meta }) => (fieldsOf(meta).includes("address") ? "changed a blog post's address" : "changed a blog post's draft"),
  "blog_post.published": ({ meta }) => (meta.via === "schedule" ? `published a blog post at its time (version ${versionOf(meta)})` : `published a blog post (version ${versionOf(meta)})`),
  "blog_post.scheduled": ({ meta }) => `scheduled a blog post (version ${versionOf(meta)})`,
  "blog_post.asked": ({ meta }) => (meta.move ? "asked to move a blog post's schedule; it waits for a person" : "asked for a blog post to be published; it waits for a person"),
  "blog_post.ask_published": ({ meta }) => (meta.at ? `scheduled a blog post a tool asked for (version ${versionOf(meta)})` : `published a blog post a tool asked for (version ${versionOf(meta)})`),
  "blog_post.sent_back": () => "sent back a blog post a tool asked to publish, with a reason",
  "blog_post.moved": () => "moved a blog post's schedule",
  "blog_post.unscheduled": () => "took a blog post off the schedule",
  "blog_post.unpublished": () => "unpublished a blog post",
  "blog_post.version_restored": ({ meta }) => `brought version ${versionOf(meta)} of a blog post back into its draft`,
  "blog_post.schedule_failed": () => "did not publish a scheduled blog post: a check stopped it",
  "blog_post.archived": () => "archived a blog post",
  "blog_post.restored": () => "brought back an archived blog post",
  "blog_post.shared": () => "drafted a social post from a blog post",
};
