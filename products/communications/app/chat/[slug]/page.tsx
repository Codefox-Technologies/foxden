import { cache } from "react";
import { cookies } from "next/headers";
import type { Metadata } from "next";
import { VisitorChat } from "@/components/VisitorChat";
import { getDatabase } from "@/lib/db/client";
import { inboxChannelState, INBOX_RETIRED_MESSAGE } from "@/lib/domain/inboxes";
import { emailAvailable } from "@/lib/email/transport";
import { VISITOR_COOKIE } from "@/lib/http/auth";
import { captchaSiteKey } from "@/lib/http/captcha";
import { defaultAppearance, embedForSlug } from "@/lib/embed/settings";
export const dynamic = "force-dynamic";
type Props = {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ link?: string }>;
};
// Shared by the metadata and the page so one request reads the inbox once.
const embedFor = cache((slug: string) => embedForSlug(getDatabase(), slug));
const channelFor = cache((slug: string) => inboxChannelState(getDatabase(), slug));
// A surface a visitor can open directly or have linked to them: the tab carries the operator's title and mark,
// never Culpeo's, and it collects visitor PII, so it stays out of search results like every other visitor-facing
// surface.
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const embed = await embedFor(slug);
  return {
    title: { absolute: embed?.appearance.title ?? "Chat" },
    robots: { index: false, follow: false },
    ...(embed?.appearance.markImage ? { icons: { icon: embed.appearance.markImage } } : {}),
  };
}
export default async function Chat({ params, searchParams }: Props) {
  const { slug } = await params;
  const { link } = await searchParams;
  const embed = await embedFor(slug);
  const channel = await channelFor(slug);
  // A channel the operator has closed. A person arriving at the address for the first time is told so in a
  // sentence, in the operator's own branding, rather than being handed a start form that fails on submit —
  // `startVisitorSession` refuses a retired channel, which is what actually enforces this.
  //
  // Someone who already has a conversation here still gets it: the chat renders whenever this browser carries a
  // visitor credential, which is what the reply-email link sets on its way through `/chat/<slug>/resume`.
  // Retiring a channel must not cut off the people the team is mid-conversation with.
  // ponytail: the cookie is not checked against this slug — a visitor holding one for a different channel sees
  // the start form and is refused on submit with the same sentence, which is a fair second-best for one request.
  // An address no inbox answers to: said plainly, instead of a start form that can only fail on submit.
  if (!channel) {
    return (
      <main className="visitor-page">
        <div className="visitor-frame">
          <section className="visitor-intro">
            <h2>There is no chat at this address</h2>
            <p>Check the chat address and try again.</p>
          </section>
        </div>
      </main>
    );
  }
  if (channel?.retiredAt && !(await cookies()).has(VISITOR_COOKIE)) {
    // The same plain frame the unsubscribe page uses, so a closed channel still looks like the operator's.
    return (
      <main className="visitor-page">
        <div className="visitor-frame">
          <section className="visitor-intro">
            <h2>{embed?.appearance.title ?? "Chat"} is not taking new conversations</h2>
            <p>{INBOX_RETIRED_MESSAGE}</p>
          </section>
        </div>
      </main>
    );
  }
  return (
    <VisitorChat key={slug} slug={slug} appearance={embed?.appearance ?? defaultAppearance()} captchaSiteKey={captchaSiteKey()} emailUpdates={emailAvailable()} linkExpired={link === "expired"} />
  );
}
