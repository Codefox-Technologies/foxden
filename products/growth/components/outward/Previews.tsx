import { AvatarStack } from "@/packages/brand/react/Avatar";
import { Icon } from "@/packages/brand/react/icons";
import { MiniFlow } from "@/components/journeys/MiniFlow";
import { getForm } from "@/lib/forms/forms";
import { openFormChange } from "@/lib/forms/held-changes";
import { journeyWithVersions, namesFor } from "@/lib/journeys/journeys";
import { listJourneyPeople } from "@/lib/journeys/people";
import { stepWords, triggerWords } from "@/lib/journeys/words";
import { STEP_KINDS } from "@/lib/journeys/kinds";
import { PreviewFrame } from "@/packages/brand/react/PreviewFrame";
import { askKey } from "@/components/outward/WaitingForYou";
import { emailDocument, pageDocument, pageTestDocuments } from "@/components/review/documents";
import type { User } from "@/lib/auth/session";
import { viewCampaign } from "@/lib/campaigns/campaigns";
import type { Db } from "@/lib/db/client";
import { designContext } from "@/lib/design/context";
import type { WaitingItem } from "@/lib/outward/types";
import { siteMenuView } from "@/lib/pages/menus";
import { pageView } from "@/lib/pages/pages";

/** How many of a group's cards are drawn with their document. */
const DRAWN = 8;

/** Bounds the document work to the first cards in each group, using the same recipient as their review. */
export async function requestPreviews(db: Db, user: User, items: WaitingItem[]) {
  const visible = [true, false].flatMap((decide) => items.filter((i) => !i.byHand && !i.onPage && i.decide === decide).slice(0, DRAWN));
  const design = visible.some((i) => i.kind === "campaign") ? await designContext(db) : null;
  const previews = new Map<string, React.ReactNode>();
  await Promise.all(visible.map(async (item) => {
    if (item.kind === "campaign" && design) {
      const c = await viewCampaign(db, item.id);
      if (c?.state === "waiting") {
        const { html } = emailDocument(design, c, user);
        previews.set(askKey(item), <PreviewFrame html={html} title={item.title} scale={0.48} />);
      }
    }
    if (item.kind === "form") {
      const [form, held] = await Promise.all([getForm(db, item.id), openFormChange(db, item.id)]);
      if (!form) return;
      const change = held?.change as Partial<Pick<typeof form, "title" | "fields">> | undefined;
      const fields = ["Email address", ...(change?.fields ?? form.fields).map((field) => field.label)];
      previews.set(askKey(item), (
        <div className="growth-form-sample">
          <div className="growth-review-form">
            <h4>{change?.title ?? form.title}</h4>
            {fields.slice(0, 3).map((label, index) => (
              <span className="growth-review-form-field" key={index}><span>{label}</span><i /></span>
            ))}
          </div>
        </div>
      ));
    }
    if (item.kind === "journey" && item.heldBy) {
      const { rows } = await listJourneyPeople(db, { journeyId: item.id.replace(/:held$/, ""), state: "held", limit: 6 });
      previews.set(askKey(item), (
        <div className="growth-people-sample">
          <AvatarStack size="lg" max={6} people={rows.map((r) => ({ name: r.name ?? r.email ?? "A contact" }))} />
          <b>{item.detail}</b>
        </div>
      ));
    } else if (item.kind === "journey") {
      const journey = await journeyWithVersions(db, item.id);
      if (journey?.draft?.state !== "waiting") return;
      const def = journey.draft.definition;
      const names = await namesFor(db, def);
      previews.set(askKey(item), (
        <div className="growth-path-sample">
          <MiniFlow definition={def} />
          <div>
            <b>{triggerWords(def.trigger, names)}</b>
            {def.steps.slice(0, 3).map((step) => (
              <div key={step.id}>
                <Icon name={STEP_KINDS[step.kind].icon} size={14} />
                <span>{stepWords(step, names)}</span>
              </div>
            ))}
          </div>
        </div>
      ));
    }
    if (item.kind !== "page") return;
    if (item.id.startsWith("menu:")) {
      const domain = item.id.slice("menu:".length);
      const menu = await siteMenuView(db, domain === "own" ? null : domain);
      if ("error" in menu || !menu.ask) return;
      previews.set(askKey(item), (
        <div className="growth-menu-sample">
          <b>{item.where}</b>
          {menu.ask.items.slice(0, 4).map((link, index) => <span key={index}>{link.label}</span>)}
        </div>
      ));
      return;
    }
    if (item.id.endsWith(":test")) {
      const docs = await pageTestDocuments(db, item.id.slice(0, -":test".length));
      if (docs?.frames.length) previews.set(askKey(item), (
        <div className="growth-test-previews">
          {docs.frames.map((f) => <PreviewFrame key={f.letter} html={f.html} title={f.letter} scale={0.24} />)}
        </div>
      ));
    } else {
      const view = await pageView(db, item.id);
      const doc = view && await pageDocument(db, view);
      if (doc) previews.set(askKey(item), <PreviewFrame html={doc.html} title={item.title} scale={0.32} />);
    }
  }));
  return previews;
}
