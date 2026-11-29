import Script from "next/script";
import { notFound } from "next/navigation";
import { getDatabase } from "@/lib/db/client";
import { embedForSlug } from "@/lib/embed/settings";
import "./preview.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Widget preview", robots: { index: false, follow: false } };

// A mock page on the instance's own origin — the origin every inbox allows implicitly — carrying the real snippet.
export default async function Preview({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const embed = await embedForSlug(getDatabase(), slug);
  if (!embed) notFound();
  return (
    <main className="embed-preview">
      <header>
        <strong>{embed.appearance.title}</strong>
        <nav aria-label="Example navigation">
          <span>Products</span>
          <span>Pricing</span>
          <span>Contact</span>
        </nav>
      </header>
      <section>
        <h1>A page like one of yours.</h1>
        <p>
          This is how the widget for the <strong>{embed.slug}</strong> inbox sits on a website. Open it in the corner, start a conversation, and answer it from the inbox. Everything it says and every colour it wears is set under Settings › Website widget.
        </p>
        <div className="placeholder" aria-hidden />
        <p>Visitors who come back to your site in the same browser return to the same conversation, and a reply that arrives while they are on another page shows on the launcher.</p>
        <div className="placeholder" aria-hidden />
      </section>
      <Script src="/embed.js" data-inbox={embed.slug} strategy="afterInteractive" />
    </main>
  );
}
