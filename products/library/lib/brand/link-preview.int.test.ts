import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { pages } from "@/lib/db/schema";
import { seedDocPage } from "@/lib/test/factories";
import { proxy } from "@/proxy";

/**
 * The card a link-preview fetcher gets for a real page names nothing of it: not its title, its space, its
 * organisation or its author, and it is the same bytes as a page id that does not exist.
 */
describe("the link card for a real page", () => {
  it("never carries the page's title, space, organisation or author, and matches an unknown id byte for byte", async () => {
    const db = getDb();
    const seeded = await seedDocPage(db);
    const title = "Q4 acquisition shortlist (board only)";
    await db.update(pages).set({ title }).where(eq(pages.id, seeded.pageId));
    const fetch = async (path: string) => {
      const url = new URL(path, process.env.BASE_URL);
      const res = await proxy(new NextRequest(url, { headers: { host: url.host, "user-agent": "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)" } }));
      expect(res.status).toBe(200);
      return res.text();
    };
    const real = await fetch(`/p/${seeded.pageId}`);
    for (const secret of [title, "acquisition", seeded.pageId, seeded.spaceId, seeded.organisationId, "Test org", "Team", "Test Admin"]) expect(real).not.toContain(secret);
    expect(real).toContain('<meta property="og:title" content="Vulpes Library">');
    expect(await fetch("/p/pge_doesnotexist")).toBe(real);
  });
});
