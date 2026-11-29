import { describe, expect, it } from "vitest";
import { slackUnfurls, type Env } from "@/lib/config/env";
import { artifactDescription, docDescription, fileDescription, isCompanyWide, markUrl, MAX_DESCRIPTION, unfurlCard, type PageCard, type PageFacts } from "./card";
import { pageLinks } from "./links";

const BASE = "https://library.example.com";

const facts = (over: Omit<Partial<PageFacts>, "space"> & { space?: Partial<PageFacts["space"]> } = {}): PageFacts => ({
  trashedAt: null,
  confidential: null,
  ...over,
  space: { visibility: "org", deletedAt: null, archivedAt: null, ...over.space },
});

describe("which pages get a card", () => {
  it("a page in a space everyone in the organisation reads", () => {
    expect(isCompanyWide(facts())).toBe(true);
    expect(isCompanyWide(facts({ confidential: false }))).toBe(true);
  });
  it("never a private space's page, nor a restricted one's (admins only, or only its members)", () => {
    expect(isCompanyWide(facts({ space: { visibility: "private" } }))).toBe(false);
    expect(isCompanyWide(facts({ space: { visibility: "admins" } }))).toBe(false);
  });
  it("never a page marked confidential, nor one in the trash", () => {
    expect(isCompanyWide(facts({ confidential: true }))).toBe(false);
    expect(isCompanyWide(facts({ trashedAt: new Date() }))).toBe(false);
  });
  it("never a page in a deleted or archived space", () => {
    expect(isCompanyWide(facts({ space: { deletedAt: new Date() } }))).toBe(false);
    expect(isCompanyWide(facts({ space: { archivedAt: new Date() } }))).toBe(false);
  });
  it("never a space whose rung is not one the ladder knows (it folds to private)", () => {
    expect(isCompanyWide(facts({ space: { visibility: "everyone" } }))).toBe(false);
  });
});

describe("which links are this Library's pages", () => {
  it("takes /p/<id> on its own origin, as Slack spelled it, once", () => {
    const url = `${BASE}/p/pge_abc123`;
    expect(pageLinks([url, `${url}/`, `${url}?v=2#h`, url], BASE)).toEqual([
      { url, pageId: "pge_abc123" },
      { url: `${url}/`, pageId: "pge_abc123" },
      { url: `${url}?v=2#h`, pageId: "pge_abc123" },
    ]);
  });
  it("ignores a link to another domain, a look-alike host, another port and plain http", () => {
    expect(pageLinks(["https://evil.example/p/pge_1", "https://library.example.com.evil.test/p/pge_1", "https://library.example.com:8443/p/pge_1", "http://library.example.com/p/pge_1"], BASE)).toEqual([]);
  });
  it("ignores a room's link, a space, a page's sub-page and anything not a URL", () => {
    expect(pageLinks([`${BASE}/r/abcdefghijklmnopqrstuv`, `${BASE}/s/handbook`, `${BASE}/p/pge_1/history`, "not a url", 42, null], BASE)).toEqual([]);
  });
  it("ignores a link that carries credentials", () => {
    expect(pageLinks(["https://user:pass@library.example.com/p/pge_1"], BASE)).toEqual([]);
  });
});

describe("the descriptions", () => {
  it("a doc's: its first words, markup stripped, front matter passed over", () => {
    const md = "---\nowner: Mo\n---\n# Holiday rota\n\nWho is **away** over the [break](https://x.test), and `who` covers.";
    expect(docDescription(md)).toBe("Who is away over the break, and who covers.");
  });
  it("a doc's description property wins", () => {
    expect(docDescription("---\ndescription: The rota for December\n---\n# Rota\n\nText.")).toBe("The rota for December");
  });
  it(`is never longer than ${MAX_DESCRIPTION} characters`, () => {
    const long = Array.from({ length: 80 }, (_, i) => `word${i}`).join(" ");
    const out = docDescription(long)!;
    expect(out.length).toBeLessThanOrEqual(MAX_DESCRIPTION);
    expect(out.endsWith("…")).toBe(true);
    expect(artifactDescription(`<body><p>${long}</p></body>`)!.length).toBeLessThanOrEqual(MAX_DESCRIPTION);
  });
  it("an artifact's: its meta description, else its first text, never its scripts or styles", () => {
    expect(artifactDescription('<html><head><meta content="Q4 &amp; beyond" name="description"><title>x</title></head><body>Body</body></html>')).toBe("Q4 & beyond");
    expect(artifactDescription("<html><head><style>p{}</style><script>var secret=1</script></head><body><script>alert(1)</script><h1>Pricing</h1><p>Three <b>plans</b>.</p></body></html>")).toBe("Pricing Three plans.");
    expect(artifactDescription("<html><body><script>x</script></body></html>")).toBeNull();
  });
  it("a file's: its name and its type", () => {
    expect(fileDescription("Agreement.docx")).toBe("Agreement.docx (Word document)");
    expect(fileDescription("deck.pdf")).toBe("deck.pdf (PDF)");
    expect(fileDescription("data.csv")).toBe("data.csv (CSV file)");
    expect(fileDescription("")).toBeNull();
  });
});

describe("the card", () => {
  const card: PageCard = { id: "pge_abc", title: "Holiday <rota> & cover", kind: "doc", spaceName: "Handbook", description: "Who is away & who covers.", updatedAt: new Date("2026-11-24T10:00:00Z") };
  const blocks = () => unfurlCard(card, BASE).blocks as Array<Record<string, any>>;

  it("is the title as a link, the description, the mark, and the space, kind and date", () => {
    expect(blocks()).toEqual([
      {
        type: "section",
        text: { type: "mrkdwn", text: "*<https://library.example.com/p/pge_abc|Holiday &lt;rota&gt; &amp; cover>*\nWho is away &amp; who covers." },
        accessory: { type: "image", image_url: "https://library.example.com/icons/apple-touch-icon.png", alt_text: "Vulpes" },
      },
      { type: "context", elements: [{ type: "mrkdwn", text: "Handbook  ·  Doc  ·  Updated <!date^1795514400^{date_short_pretty}|24 Nov 2026>" }] },
    ]);
  });
  it("says nothing of who wrote it", () => {
    const json = JSON.stringify(unfurlCard({ ...card, kind: "file" }, BASE));
    expect(json).not.toMatch(/author|by |written/i);
  });
  it("carries the same fixed mark whatever the page (nothing made from a page is served)", () => {
    const a = unfurlCard(card, BASE).blocks[0] as Record<string, any>;
    const b = unfurlCard({ ...card, id: "pge_other", title: "Other", kind: "artifact", spaceName: "Sales" }, `${BASE}/`).blocks[0] as Record<string, any>;
    expect(a.accessory.image_url).toBe(markUrl(BASE));
    expect(b.accessory.image_url).toBe(a.accessory.image_url);
    expect(a.accessory.image_url).not.toContain("pge_");
  });
  it("leaves the description out when there is none, and names an artifact a page", () => {
    const out = unfurlCard({ ...card, kind: "artifact", description: null }, BASE).blocks as Array<Record<string, any>>;
    expect(out[0]!.text.text).toBe("*<https://library.example.com/p/pge_abc|Holiday &lt;rota&gt; &amp; cover>*");
    expect(out[1]!.elements[0].text).toContain("  ·  Page  ·  ");
  });
});

describe("the switch", () => {
  const env = (over: Partial<Env>) => ({ BASE_URL: `${BASE}/`, ...over }) as Env;
  it("is off unless both the bot token and the signing secret are set", () => {
    expect(slackUnfurls(env({}))).toBeNull();
    expect(slackUnfurls(env({ SLACK_BOT_TOKEN: "xoxb-1" }))).toBeNull();
    expect(slackUnfurls(env({ SLACK_SIGNING_SECRET: "s" }))).toBeNull();
    expect(slackUnfurls(env({ SLACK_BOT_TOKEN: "xoxb-1", SLACK_SIGNING_SECRET: "s" }))).toEqual({ token: "xoxb-1", signingSecret: "s", baseUrl: BASE });
  });
});
