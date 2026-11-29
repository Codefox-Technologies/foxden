import { describe, expect, it } from "vitest";
import { isLinkPreviewFetcher, linkPreviewPage, type PreviewCard } from "../src/http/link-preview.ts";

const image = { url: "/opengraph-image", width: 1200, height: 627, alt: "Vulpes Library" };
const card = (over: Partial<PreviewCard["openGraph"]> = {}): PreviewCard => {
  const og = { type: "website", siteName: "Vulpes Library", title: "Vulpes Library", description: "Everything a company writes.", images: [image], ...over };
  return { openGraph: og, twitter: { card: "summary_large_image", title: og.title, description: og.description, images: og.images } };
};

describe("isLinkPreviewFetcher", () => {
  it("names the fetchers chat tools unfurl a pasted link with", () => {
    for (const ua of [
      "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)",
      "Slack-ImgProxy (+https://api.slack.com/robots)",
      "WhatsApp/2.23.20.0",
      "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
      "facebookexternalhit/1.1 Facebot Twitterbot/1.0",
      "Twitterbot/1.0",
      "LinkedInBot/1.0 (compatible; Mozilla/5.0; Apache-HttpClient +http://www.linkedin.com)",
      "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)",
      "TelegramBot (like TwitterBot)",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.1.1 Safari/605.1.15 (Applebot/0.1)",
      "Mozilla/5.0 (Windows NT 6.1; WOW64) SkypeUriPreview Preview/0.5 skype-url-preview@microsoft.com",
    ]) {
      expect(isLinkPreviewFetcher(ua), ua).toBe(true);
    }
  });

  it("never takes a person's browser, in-app browsers included, for one (they must still reach sign-in)", () => {
    for (const ua of [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.5; rv:132.0) Gecko/20100101 Firefox/132.0",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/440.0]",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 LinkedInApp/9.29",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Twitter for iPhone/10.0",
      "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36 Telegram-Android/10.5.0",
      "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36 Instagram 300.0",
    ]) {
      expect(isLinkPreviewFetcher(ua), ua).toBe(false);
    }
    expect(isLinkPreviewFetcher(null)).toBe(false);
    expect(isLinkPreviewFetcher("")).toBe(false);
  });
});

describe("linkPreviewPage", () => {
  it("is the card's tags with absolute images, the product's name as the title, and an empty body", () => {
    const html = linkPreviewPage(card(), "https://library.example.test");
    expect(html).toContain("<title>Vulpes Library</title>");
    expect(html).toContain('<meta property="og:title" content="Vulpes Library">');
    expect(html).toContain('<meta property="og:image" content="https://library.example.test/opengraph-image">');
    expect(html).toContain('<meta name="twitter:image" content="https://library.example.test/opengraph-image">');
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image">');
    expect(html).toContain("<body></body>");
    expect(html).not.toContain("<script");
  });

  it("escapes every value, so a card's text cannot break out of its attribute and inject markup", () => {
    const html = linkPreviewPage(card({ siteName: "</title><script>alert(1)</script>", description: '"><script>alert(2)</script>' }), "https://x.test");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain('content="&quot;&gt;&lt;script&gt;alert(2)&lt;/script&gt;"');
  });
});
