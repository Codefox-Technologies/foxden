import { latestPageTest } from "@/lib/pages/tests";
import { mergeValuesOf } from "@/lib/campaigns/freeze";
import { env } from "@/lib/config/env";
import { type DesignContext, previewUnsubscribeUrl } from "@/lib/design/context";
import { renderEmail } from "@/lib/design/render";
import { pageContextFor, pageSite } from "@/lib/pages/context";
import { listVersions, pageView, type PageView } from "@/lib/pages/pages";
import { renderPage } from "@/lib/pages/render";
import type { CampaignView } from "@/lib/campaigns/campaigns";
import type { User } from "@/lib/auth/session";
import type { Db } from "@/lib/db/client";

/** The same sample recipient and company in the queue and in the full review. */
export function emailDocument(design: DesignContext, c: Pick<CampaignView, "subject" | "document">, user: User) {
  const ctx = { companyAccent: design.companyAccent, company: design.company };
  const html = renderEmail(
    c.document,
    {
      ...ctx,
      baseUrl: env().BASE_URL,
      unsubscribeUrl: previewUnsubscribeUrl(),
      values: mergeValuesOf({ id: user.id, email: user.email, firstName: user.name.split(/\s+/)[0] ?? null, lastName: user.name.split(/\s+/).slice(1).join(" ") || null, company: null, attributes: {} }),
      subject: c.subject,
    },
    { lint: false },
  ).html;
  return { ctx, html };
}

/** The version the person would release, even when a newer draft exists. */
export async function pageDocument(db: Db, view: PageView) {
  if (!view.ask) return null;
  const site = await pageSite(db);
  const versions = await listVersions(db, view.page.id);
  const asked = versions.find((v) => v.id === view.ask!.versionId);
  if (!asked) return null;
  const html = renderPage(asked.document, await pageContextFor(db, site, { ...view.page, name: asked.name }, view.domain, asked.document), { preview: true, noScript: true }).html;
  return { asked, html };
}

/** The versions under review, or only the winner on a promotion request. */
export async function pageTestDocuments(db: Db, pageId: string) {
  const [view, test] = await Promise.all([pageView(db, pageId), latestPageTest(db, pageId)]);
  if (!view || !test?.ask) return null;
  const site = await pageSite(db);
  const shown = test.ask.action === "promote" ? test.variants.filter((v) => v.letter === test.ask!.letter) : test.variants;
  const frames = await Promise.all(
    shown.map(async (v) => ({ letter: v.letter, weight: v.weightNow, html: renderPage(v.document, await pageContextFor(db, site, view.page, view.domain, v.document), { preview: true, noScript: true }).html })),
  );
  return { view, test: { ...test, ask: test.ask }, frames };
}
