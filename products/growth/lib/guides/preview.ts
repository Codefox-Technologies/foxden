import { pageSettings, type PageDocument } from "@/lib/pages/document";
import { renderPage, type PageContext } from "@/lib/pages/render";
import type { GuideView } from "./views";

/** Client-safe; nothing in it posts. */

const BLOCK_ID = "guidepreview";

export function guidePreviewHtml(view: GuideView, page: PageContext): string {
  const doc: PageDocument = {
    version: 1,
    blocks: [{ type: "guide", id: BLOCK_ID, guideId: view.id, style: "card", showCover: true }],
    settings: pageSettings({ header: { show: false }, index: false }),
  };
  return renderPage(doc, { ...page, name: view.title || page.name, guides: { [view.id]: view } }, { preview: true, noScript: true }).html;
}
