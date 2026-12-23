import { HEAD } from "@/lib/brand/head";
import type { GuideFileType, GuideNotMailable, GuideRequestState, GuideViaKind } from "@/lib/db/schema";

export const GUIDE_LIMITS = {
  name: 120,
  title: 120,
  description: 400,
  button: 40,
  after: 300,
  emailLine: 400,
  label: 80,
  fields: 3,
  fileName: 200,
  bytes: 50 * 1024 * 1024,
} as const;

export const GUIDE_DEFAULTS = {
  button: "Send me the guide",
  after: "Check your email: the link to download it is on its way.",
  emailLine: "Here is the guide you asked for. The link works for 30 days.",
} as const;

export const GUIDE_REFUSE = {
  notFound: "No guide has that id: list_guides, or the Guides page, names them.",
  name: "Name the guide.",
  title: "Give the guide a title: it is what people read first.",
  archived: "This guide is archived. Bring it back first.",
  waitsAlready: "A change to this guide already waits for a person: it is released or sent back on the guide's page first.",
  askedAlready: "This guide already waits for a person to turn it on.",
  onAlready: "This guide is already on.",
  form: (name: string) => `${name} is not one of your live sign-up forms. Choose another, or none.`,
  formId: "No live sign-up form has that id: list_forms, or the Forms page, names them.",
  cover: "The cover is a picture from the image library: its src from list_images or upload_image.",
  delivery: 'delivery is "email" (a link by email) or "both" (by email, and a download at once on the page).',
  newsletterAsk: 'newsletter_ask is "with" (asking for the guide joins its newsletter, said beside the button) or "box" (asked separately with an unticked box).',
  fields: 'fields is a list of { field: "first_name" | "last_name" | "company", label?, required? }, each at most once.',
} as const;

/** A file is read for what it is from its first bytes, never its name. */
export const GUIDE_FILE_REFUSE = {
  kind: (name: string) => `${name} is not a file a guide can offer. Upload a PDF, an EPUB, or a Word, Excel or PowerPoint file.`,
  tooLarge: "That file is larger than 50 MB.",
  empty: "That file is empty.",
  base64: "content_base64 must be the file's bytes as base64, or a foxden-file:<id> handle.",
} as const;

export const FILE_TYPE_WORDS: Readonly<Record<GuideFileType, string>> = { pdf: "PDF", epub: "EPUB", docx: "Word", xlsx: "Excel", pptx: "PowerPoint" };

export function fileWords(type: GuideFileType, bytes: number): string {
  const size = bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${FILE_TYPE_WORDS[type]}, ${size}`;
}

export const GUIDE_COPY = {
  asIs: "People get this file exactly as it is. Check its details (author, comments, tracked changes) before you upload it.",
  delivery: {
    email: { label: "By email", description: "People get a link to download it by email. It proves the address is theirs." },
    both: { label: "By email, and a download at once on the page", description: "A download link shows as soon as they ask, and the email follows." },
  },
  deliveryNote: { email: "We email you a link to download it.", both: "Download it here and get a copy by email." },
  alsoGet: (topics: readonly string[]) => `You will also get ${topics.length ? topics.join(" and ") : "our newsletter"} by email. You can unsubscribe at any time.`,
  newsletterAsk: {
    with: { label: "With the guide", about: "Asking for the guide joins its newsletter, said beside the button: at once on a single opt-in form, and on a form that confirms by email, downloading it from the guide's email confirms the sign-up." },
    box: { label: "Ask separately with an unticked box", about: "A box under the fields, never ticked for them; its own confirmation button rides in the guide's email." },
  },
  emailAddress: "Email address",
  offCard: `Switched off: it takes no requests until a person turns it on.`,
  noFileCard: "No file yet: it takes requests once it has one.",
  manage: `Anyone who can use ${HEAD.name} makes and changes guides.`,
} as const;

export const GUIDE_ASK_COPY = {
  waits: "The guide is made, switched off: it takes no requests until a person turns it on, on its page.",
  turnOnWaits: "Your ask to turn the guide on waits for a person, on its page.",
  asks: "Take requests",
} as const;

export const GUIDE_REQUEST_LIMITS = {
  /** Within this it sends nothing new. */
  repeatMinutes: 10,
  perDay: 3,
  /** From the last email for its request. */
  linkDays: 30,
  /** In all. */
  downloads: 50,
  /** On a counter of its own. */
  pageDownloads: 5,
  /** From one address. */
  viewsPerMinute: 60,
  downloadsPerMinute: 20,
  /** Cut to this. */
  answer: 200,
} as const;

/** Never anything Growth knows about the address. */
export const GUIDE_REQUEST_COPY = {
  emailError: "Enter an email address, such as name@example.com.",
  required: "This is needed.",
  tooLong: `Keep this under ${GUIDE_REQUEST_LIMITS.answer} characters.`,
  closed: "This guide is not available yet.",
  archived: "This guide is no longer offered.",
  captcha: "Please confirm you are a person, then ask again.",
  tooMany: "Too many requests from here. Wait a minute, then ask again.",
  origin: "This guide cannot be asked for from this site.",
  downloadNow: "Download now",
  doneTitle: "Thank you",
  /** It cannot say which field, so it says what each needs. */
  invalid: "Something was missing. Give your email address and fill in what is asked for, then ask again.",
  preview: "This is a preview: nothing is sent. Once the page is published, this guide takes requests.",
  privacy: "Privacy notice",
} as const;

export const GUIDE_MAIL_COPY = {
  subject: (title: string) => `Your guide: ${title}`,
  preheader: "The link to download it.",
  download: "Download the guide",
  file: "The file",
  topicHeading: (topics: string, company: string) => `You also asked for ${topics} from ${company}`,
  topicLine: "Press the button to say yes. Downloading the guide does not sign you up.",
  /** The download from this email confirms the sign-up. */
  joinedHeading: (topics: string, company: string) => `With the guide you also get ${topics} from ${company}`,
  /** The days the waiting sign-up has left: the link lasts longer. */
  joinedLine: (days: number) =>
    `Downloading the guide from this email within ${days === 1 ? "a day" : `${days} days`} confirms it. You can unsubscribe at any time, with the link in every email.`,
  topicButton: (topics: string) => `Yes, send me ${topics}`,
  footer: (company: string, title: string, host: string) => `${company} sent this because this address asked for ${title} on ${host}. You will not get anything else unless you asked for it.`,
  linkLife: `The link works for ${GUIDE_REQUEST_LIMITS.linkDays} days.`,
} as const;

export const GUIDE_DOWNLOAD_COPY = {
  button: "Download",
  expiredTitle: "This link has expired",
  expiredBody: "Ask for the guide again on the page where you found it.",
  askAgainAt: "Ask for the guide again:",
  tooOftenTitle: "This link has been used too often",
  tooOftenBody: "Ask for the guide again on the page where you found it.",
  busyTitle: "Too many downloads from here",
  busyBody: "Wait a minute, then try again.",
  missingTitle: "This file is not available right now",
  missingBody: "Try again in a little while.",
} as const;

export const GUIDE_VIA_WORDS: Readonly<Record<GuideViaKind, string>> = {
  page: "A web page",
  post: "A blog post",
  script: "Your website",
  popup: "Your website's pop-up",
};

export const GUIDE_REQUEST_STATE_WORDS: Readonly<Record<GuideRequestState, { label: string; tone: "success" | "warning" | "danger" | "quiet" }>> = {
  queued: { label: "Sending", tone: "quiet" },
  mailed: { label: "Delivered", tone: "success" },
  not_mailable: { label: "Not mailed", tone: "warning" },
  failed: { label: "Not sent", tone: "danger" },
  trap: { label: "Not sent", tone: "quiet" },
};

export const GUIDE_NOT_MAILABLE_WORDS: Readonly<Record<GuideNotMailable, string>> = {
  bounced: "The address bounced before: it is on the do-not-mail list.",
  complained: "The address marked an email as spam: it is on the do-not-mail list.",
  manual: "The address is on the do-not-mail list.",
  fennec: "Fennec says not to email this address.",
  held: "Held while a burst of requests passed. Asking again sends it.",
};

export const GUIDE_MAIL_PROBLEM = {
  mailOff: "No mail service is set up, so the email could not go.",
  noSender: "There is no default sender to send from: choose one on Settings, Sending.",
  archived: "The guide was archived before its email went.",
  refused: (detail: string) => `The mail service did not take it: ${detail}`.slice(0, 300),
} as const;

export const guideMailHeldTitle = (name: string): string => `Many requests for ${name} in a few minutes: its emails wait until it passes.`;
