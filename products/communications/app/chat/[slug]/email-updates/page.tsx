import { config } from "@/lib/config";
import { getDatabase } from "@/lib/db/client";
import { verifyLink } from "@/lib/email/links";
import { defaultAppearance, embedForSlug } from "@/lib/embed/settings";

export const dynamic = "force-dynamic";
export const metadata = { title: "Email updates", referrer: "no-referrer" };

// Where "Stop reply emails" in a reply email lands. Opening it changes nothing; the button does.
export default async function EmailUpdates({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ t?: string; done?: string }>;
}) {
  const { slug } = await params;
  const { t = "", done } = await searchParams;
  const appearance = (await embedForSlug(getDatabase(), slug))?.appearance ?? defaultAppearance();
  const valid = verifyLink(config().APP_SECRET, t, "unsubscribe") !== null;
  const chat = `/chat/${encodeURIComponent(slug)}`;
  return (
    <main className="visitor-page">
      <div className="visitor-frame">
        <section className="visitor-intro">
          {!valid ? (
            <>
              <h2>This link has expired</h2>
              <p>You can still read and answer your conversation in the chat.</p>
            </>
          ) : done ? (
            <>
              <h2>Reply emails are off</h2>
              <p>{appearance.title} won&apos;t email you about replies to this conversation. Replies still appear in the chat, and you can turn emails back on there by adding your address again.</p>
            </>
          ) : (
            <>
              <h2>Stop reply emails?</h2>
              <p>{appearance.title} emails you when someone replies to your conversation. Replies will still appear in the chat.</p>
              <form method="post" action={`${chat}/email-updates/stop?t=${encodeURIComponent(t)}`}>
                <button className="fx-btn fx-btn-primary">Stop reply emails</button>
              </form>
            </>
          )}
          <p><a href={chat}>Go to the chat</a></p>
        </section>
      </div>
    </main>
  );
}
