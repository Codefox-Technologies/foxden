import { composeEmail } from "@codefox/shared/email/compose.ts";
import { emailButton, emailNote, LINK_FALLBACK, resolveEmailBrand } from "@codefox/shared/email/shell.ts";
import { contentEmailBrand } from "@/lib/design/palette";
import { FORM_LIMITS, topicList } from "@/lib/forms/words";
import { GUIDE_DEFAULTS, GUIDE_MAIL_COPY } from "./words";

/**
 * No unsubscribe header: it is the one message the person asked for, not marketing. In the company's brand, never
 * Growth's own. When the guide asks separately, only its own button says yes to the topics. Pure.
 */

export interface GuideMailInput {
  company: string;
  accent: string | null;
  /** The company's logo at an absolute https address, or null. */
  logoUrl: string | null;
  title: string;
  emailLine: string;
  file: string;
  downloadUrl: string;
  host: string;
  /** A sign-up waiting for the person's yes. */
  topic: { topics: readonly string[]; url: string } | null;
  /** Confirmed by the download from this email. */
  joined?: readonly string[] | null;
  joinedDays?: number;
}

function button(brand: ReturnType<typeof resolveEmailBrand>, url: string, label: string) {
  return [
    { html: `<div style="margin:4px 0 12px">${emailButton(brand, { url, label })}</div>`, text: `${label}: ${url}` },
    { html: emailNote(brand, `${LINK_FALLBACK} ${url}`), text: "" },
  ];
}

export function guideMail(input: GuideMailInput): { subject: string; html: string; text: string } {
  const brand = resolveEmailBrand({ name: input.company, accent: input.accent, logoUrl: input.logoUrl }, contentEmailBrand(input.company));
  const topics = input.topic ? topicList(input.topic.topics) : null;
  const { html, text } = composeEmail({
    brand,
    preheader: GUIDE_MAIL_COPY.preheader,
    title: input.title,
    body: [
      input.emailLine.trim() || GUIDE_DEFAULTS.emailLine,
      { rows: [[GUIDE_MAIL_COPY.file, input.file]] },
      ...button(brand, input.downloadUrl, GUIDE_MAIL_COPY.download),
      ...(input.joined ? [{ heading: GUIDE_MAIL_COPY.joinedHeading(topicList(input.joined), input.company) }, GUIDE_MAIL_COPY.joinedLine(input.joinedDays ?? FORM_LIMITS.confirmDays)] : []),
      ...(input.topic && topics
        ? [{ heading: GUIDE_MAIL_COPY.topicHeading(topics, input.company) }, GUIDE_MAIL_COPY.topicLine, ...button(brand, input.topic.url, GUIDE_MAIL_COPY.topicButton(topics))]
        : []),
    ],
    footer: [GUIDE_MAIL_COPY.linkLife, GUIDE_MAIL_COPY.footer(input.company, input.title, input.host)],
  });
  return { subject: GUIDE_MAIL_COPY.subject(input.title), html, text };
}
