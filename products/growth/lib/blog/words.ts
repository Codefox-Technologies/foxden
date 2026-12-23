import { HEAD } from "@/lib/brand/head";
import { waitingWords } from "@/lib/outward/words";

/** Client-safe. */

type Tone = "neutral" | "quiet" | "accent" | "info" | "success" | "warning" | "danger";

export const BLOG_LIMITS = {
  name: 80,
  description: 300,
  categories: 30,
  menu: 8,
  categoryName: 60,
  categoryDescription: 300,
  slug: 80,
  note: 500,
  reason: 300,
} as const;

/** The blog's own paths use them. */
export const RESERVED_SLUGS: readonly string[] = ["category", "page", "feed", "search", "tag", "author", "d", "go", "w"];

export const BLOG_REFUSE = {
  noName: "Name the blog.",
  nameLong: `Keep the blog's name under ${BLOG_LIMITS.name} characters.`,
  descriptionLong: `Keep the blog's description under ${BLOG_LIMITS.description} characters.`,
  manageAddress: `Only a person who can manage ${HEAD.name} chooses the blog's address.`,
  noDomain: (id: string) => `No address has the id "${id}": list_page_domains, or Settings, Websites, names them.`,
  domainRemoved: (host: string) => `${host} was removed from your addresses. Choose another.`,
  /** An address for short links answers a code at its root: the blog never takes it. */
  domainIsLinks: (host: string) => `${host} is an address for short links, and the codes printed for it must keep working. Add another address for the blog on Settings, Websites, such as blog.${host.split(".").slice(1).join(".")}.`,
  domainHasPages: (host: string, names: readonly string[]) => `${host} has pages on it: ${names.join(", ")}. Choose an address of its own for the blog, such as blog.${host.split(".").slice(1).join(".")}.`,
  noForm: (id: string) => `No form has the id "${id}": list_forms, or the Forms page, names them.`,
  formClosed: (name: string) => `${name} is archived, or Pampas fills it: choose one of your live sign-up forms for the end of every post.`,
  noGuide: (id: string) => `No guide has the id "${id}": list_guides, or the Guides page, names them.`,
  guideClosed: (name: string) => `${name} is archived: choose one of your live guides for the end of every post, or bring it back on its page.`,
  oneEnd: "The end of every post offers a sign-up form or a guide: one of them, or neither.",
  waitsAlready: "A change to the blog already waits for a person: it is released or sent back on Blog settings first.",
} as const;

export const BLOG_CHANGE_REFUSE = {
  changed: "The blog, or the change asked for, moved after you looked: look at it again, then decide.",
  noLongerWaiting: "That change no longer waits: it was released or sent back.",
  personOnly: "Only a person releases a change to the blog, or sends it back, on Blog settings.",
  sayWhy: "Say why you are sending it back: the asker reads it.",
  reasonLong: `Keep the reason under ${BLOG_LIMITS.reason} characters.`,
} as const;

export const CATEGORY_REFUSE = {
  noName: "Name the category.",
  nameLong: `Keep a category's name under ${BLOG_LIMITS.categoryName} characters.`,
  descriptionLong: `Keep a category's description under ${BLOG_LIMITS.categoryDescription} characters.`,
  slug: "A category's address is 1 to 60 lower-case letters, digits and hyphens, and starts and ends with a letter or a digit.",
  taken: (slug: string) => `The category ${slug} exists. Choose another name.`,
  limit: `A blog holds at most ${BLOG_LIMITS.categories} categories.`,
  menu: `At most ${BLOG_LIMITS.menu} categories show in the menu.`,
  slugLive: "Live posts are listed at this category's address: keep it while they are.",
  notFound: (id: string) => `No category has the id "${id}": list_blog_categories, or Blog, Categories, names them.`,
  archived: "This category is archived. Bring it back first.",
  position: "A category's place is a whole number from 1, its place in the menu.",
} as const;

export const POST_REFUSE = {
  notFound: (id: string) => `No blog post has the id "${id}": list_blog_posts, or the Blog page, names them.`,
  archived: "This post is archived. Bring it back first.",
  slug: "A post's address is 1 to 80 lower-case letters, digits and hyphens, and starts and ends with a letter or a digit.",
  taken: (slug: string) => `The address ${slug} is taken by another post. Choose another.`,
  reserved: (slug: string) => `${slug} is a word the blog uses for itself. Choose another.`,
  live: "Unpublish the post before you change its address: people may have it already.",
  scheduled: "Take the post off the schedule before you change its address: it goes live at the address it was scheduled with.",
  asked: "A tool asked to publish this post at its address: publish the ask or send it back before you change the address.",
  stale: "Someone changed this post since you opened it. Your changes are still here: copy what you need, then reload.",
  oneSource: "Start from a headline and categories, a document, or a post to copy: one of them.",
  noCategory: (id: string) => `No category has the id "${id}": list_blog_categories, or Blog, Categories, names them.`,
  archivedCategory: (name: string) => `${name} is archived. Choose another category, or bring it back first.`,
} as const;

export const PUBLISH_REFUSE = {
  changed: "This post changed since you opened it. Look at it again.",
  cannotGoLive: (fix: string) => `This post cannot go live yet: ${fix.replace(/\.$/, "")}.`,
  waitsAlready: "This post already waits for a person.",
  slugMoved: "The post's address changed after this version was asked for: send it back, and ask again at the new address.",
  tooSoon: "Choose a time at least two minutes from now.",
  noTime: "Choose a day and a time to move it to.",
  tooFar: "Choose a time at most a year from now.",
  time: 'Give the time with its offset, such as "2027-03-11T09:00:00+00:00" (or "...Z" for UTC): a time without one could be read on the wrong clock.',
  zone: "Give the zone as an IANA name, such as Europe/London.",
  nothingNew: "The draft is the same as the live post: there is nothing to publish.",
  personOnly: "Only a person can publish what a tool asked to publish.",
  noLongerWaiting: "This is no longer waiting: someone answered it, or the post was archived.",
  sayWhy: "Say why, so whoever asked can put it right.",
  reasonLong: `Keep the reason under ${BLOG_LIMITS.reason} characters.`,
  noteLong: `Keep the note under ${BLOG_LIMITS.note} characters.`,
  notScheduled: "This post is not scheduled: schedule it first, from its record or the editor.",
  scheduleChanged: "The schedule changed since you looked: look at it again.",
  noVersion: (n: string) => `This post has no version ${n}: list_blog_post_versions names them.`,
  placeholders: (found: readonly string[]) => {
    const named = found.length === 1 ? found[0]! : `${found.slice(0, -1).join(", ")} and ${found.at(-1)}`;
    return `The post still has ${named}. Fill ${found.length === 1 ? "it" : "them"} in or take ${found.length === 1 ? "it" : "them"} out before it goes live.`;
  },
  looseWords: (who: string) => `This post holds the words of ${who}'s testimonial, which is not agreed (it waits for their agreement, or was withdrawn). Take those words out, or publish once they have agreed.`,
} as const;

export const PUBLISH_WORDS = {
  asked: (asker: string, headline: string) => `${asker} asks to publish ${headline}`,
  askedBody: "It waits for you: publish it, or send it back with a reason.",
  published: (person: string, headline: string) => `${person} published ${headline}`,
  scheduled: (person: string, headline: string) => `${person} scheduled ${headline}`,
  sentBack: (person: string, headline: string) => `${person} sent back ${headline}`,
  failed: (headline: string) => `${headline} did not go live at its time`,
  failedBody: (fix: string) => `${fix.replace(/\.$/, "")}. Fix it and schedule it again.`,
} as const;

/** `PAGE_RESULTS_WORDS` with "post" for "page". Keep the two the same. */
export const BLOG_RESULTS_WORDS = [
  "Views count each time the post was opened. One person opening it three times is three views; we do not tell visitors apart, and nothing is stored in their browser.",
  "Programs we recognise (search engines, link previews) are not counted. Ones that pass as a browser are, and one computer can add up to 60 views a minute: a view is an opening, not a person.",
  "Guide requests are people who asked for a guide on this post: one in it, or the blog's guide at the end of every post.",
  "Sign-ups are people who filled in a form on this post: one in it, or the blog's form at the end of every post. Confirmed: they also clicked the link in the email.",
  "Per 100 views: guide requests for every 100 views in the same days.",
  "Days run midnight to midnight UTC.",
] as const;

export const SHARE_REFUSE = {
  notOut: "Publish or schedule the post first: a social post needs its address.",
} as const;

export const POST_STATE_COPY = {
  draft: { label: "Draft", tone: "quiet" },
  scheduled: { label: "Scheduled", tone: "info" },
  live: { label: "Live", tone: "success" },
  changed: { label: "Live with changes", tone: "info" },
  waiting: { label: waitingWords(true), tone: "warning" },
  archived: { label: "Archived", tone: "quiet" },
} as const satisfies Record<string, { label: string; tone: Tone }>;
export type PostState = keyof typeof POST_STATE_COPY;

export const UNTITLED_POST = "Untitled post";

export const BLOG_EMPTY = {
  title: "No posts yet",
  hint: "Write for your customers on your own address: posts in your company's look, listed by search engines and sent to feed readers.",
  action: "Write your first post",
} as const;

export const CATEGORIES_EMPTY = {
  title: "No categories yet",
  hint: "Categories group your posts and give each group a page of its own, such as Warehouse tips.",
  action: "Make a category",
} as const;

export const BLOG_PART_WORDS: Readonly<Record<string, string>> = {
  name: "Name",
  description: "Description",
  domainId: "Address",
  look: "Look, footer, feed and search engines",
  endFormId: "End of every post",
  endGuideId: "End of every post",
};

export const CATEGORY_PART_WORDS: Readonly<Record<string, string>> = {
  name: "Name",
  slug: "Address",
  description: "Description",
  inMenu: "In the menu",
  position: "Place in the menu",
  archivedAt: "Archived",
};

export const BLOG_READER_WORDS = {
  gone: { title: "There is no post here", body: "The address may be mistyped, or the post was taken down." },
  skip: "Skip to the post",
  skipList: "Skip to the posts",
  more: (blog: string) => `More from ${blog}`,
  older: "Older posts",
  newer: "Newer posts",
  pageOf: (page: number, pages: number) => `Page ${page} of ${pages}`,
  formInFeed: (title: string) => (title ? `Sign up for ${title} on the post` : "Sign up on the post"),
  guideInFeed: (title: string) => (title ? `Get ${title} on the post` : "Get the guide on the post"),
} as const;
