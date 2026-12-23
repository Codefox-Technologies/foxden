import { pageTestDocuments } from "../documents";
import { Icon } from "@/packages/brand/react/icons";
import { PreviewFrame } from "@/packages/brand/react/PreviewFrame";
import type { User } from "@/lib/auth/session";
import type { Db } from "@/lib/db/client";
import type { WaitingItem } from "@/lib/outward/types";
import { PAGE_TEST_WORDS } from "@/lib/pages/words";
import { releaseTestAskAction, sendBackTestAskAction } from "@/app/(app)/pages/test-actions";
import { releaseMenuAskAction, sendBackMenuAskAction } from "@/app/(app)/pages/menu/actions";
import { siteMenuView } from "@/lib/pages/menus";
import { menuChanges } from "@/lib/pages/menu-diff";
import type { ReviewView } from "../load";
import { ReviewBody } from "../ReviewBody";
import type { Call } from "../types";

/**
 * Each variant is drawn frozen as it was asked, with the release bound to what the drawer drew; never
 * for an agent.
 */

const form = (act: (prev: never, form: FormData) => Promise<unknown>): Call => ({ shape: "form", act: act as unknown as Extract<Call, { shape: "form" }>["act"], fields: {} });
const bare = (act: () => Promise<unknown>): Call => ({ shape: "bare", act: act as Extract<Call, { shape: "bare" }>["act"] });

async function menuReview(db: Db, item: WaitingItem): Promise<ReviewView | null> {
  const raw = item.id.slice("menu:".length);
  const domainId = raw === "own" ? null : raw;
  const view = await siteMenuView(db, domainId);
  if ("error" in view || !view.ask) return null;
  const pathOf = new Map(view.pages.map((p) => [p.id, domainId ? (p.isHome ? "/" : `/${p.slug}`) : `/l/${p.slug}`]));
  const key = domainId ?? "";
  return {
    body: (
      <ReviewBody item={item} thing={<ol className="growth-page-list">
          {view.ask.items.map((i, n) => (
            <li key={n}>
              {i.label} <span className="growth-muted">{i.kind === "page" ? (pathOf.get(i.pageId) ?? "") : i.href}</span>
            </li>
          ))}
        </ol>}
        extra={<><h4 className="growth-review-parts-title">What changes</h4><ul className="growth-page-list growth-muted">
          {menuChanges(view.live, view.ask.items).map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul></>} />
    ),
    decision: item.decide
      ? {
          confirm: `This menu goes live on every page at ${item.where} with a menu block.`,
          blocked: null,
          release: bare(releaseMenuAskAction.bind(null, key, view.ask.fingerprint)),
          done: { words: "The menu is live, as asked." },
          sendBack: form(sendBackMenuAskAction.bind(null, key)),
          sendBackDone: "Sent back. Nothing changes on your pages.",
          reason: true,
          reasonMax: 300,
        }
      : null,
    readOnly: null,
  };
}

export async function pagesDepthReview(db: Db, _user: User, item: WaitingItem): Promise<ReviewView | null> {
  if (item.id.startsWith("menu:")) return menuReview(db, item);
  if (!item.id.endsWith(":test")) return null;
  const docs = await pageTestDocuments(db, item.id.slice(0, -":test".length));
  if (!docs) return null;
  const { view, test, frames } = docs;
  const where = view.address.replace(/^https?:\/\//, "");
  return {
    body: (
      <ReviewBody item={item} facts={<>
          <li>
            <Icon name="globe" size={14} />
            {where}
          </li>
          {test.ask.action === "start" ? (
            <li>
              <Icon name="split" size={14} />
              {PAGE_TEST_WORDS.autoLabel}: {test.test.autoPromote ? "on" : "off"}
            </li>
          ) : null}</>}
        thing={<div className="growth-test-frozen">
          {frames.map((f) => (
            <figure key={f.letter} className="growth-test-frozen-one">
              <figcaption>
                <strong>{f.letter}</strong> <span className="growth-muted">{test.ask.action === "start" ? `${f.weight}% of views` : "every view"}</span>
              </figcaption>
              <PreviewFrame html={f.html} title={`Variant ${f.letter}, as a visitor would see it`} scale={0.4} height={260} eager />
            </figure>
          ))}
        </div>} />
    ),
    decision: item.decide
      ? {
          confirm:
            test.ask.action === "start"
              ? `These versions go to the visitors of ${where} at once, split by weight. ${PAGE_TEST_WORDS.autoSays(test.test.autoPromote)}`
              : `Variant ${test.ask.letter}'s version goes to every visitor of ${where} at once.`,
          blocked: null,
          release: bare(releaseTestAskAction.bind(null, test.test.id, test.ask.fingerprint)),
          done: { words: test.ask.action === "start" ? "The test is running, as asked." : `${test.ask.letter} is the page, as asked.` },
          sendBack: form(sendBackTestAskAction.bind(null, test.test.id)),
          sendBackDone: "Sent back. Nothing public changes.",
          reason: true,
          reasonMax: 300,
        }
      : null,
    readOnly: null,
  };
}
