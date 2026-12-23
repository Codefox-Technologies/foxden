import { canManage } from "@/lib/auth/require";
import type { WaitingItem } from "@/lib/outward/types";
import { openSiteChange, releaseNames, SEND_BACK_MAX, siteChangeFingerprint, siteReleaseRows } from "@/lib/sites/held-changes";
import { getSite } from "@/lib/sites/sites";
import { siteAskFingerprint } from "@/lib/sites/switched-off";
import { answerSiteAskAction, releaseSiteChangeAction, sendBackSiteChangeAction, turnOnSiteAction } from "@/app/(app)/sites/actions";
import { ReviewBody, ReviewParts } from "../ReviewBody";
import type { Call } from "../types";
import type { AreaReviews } from "./index";
import { RELEASE_SAYS } from "@/lib/outward/release-words";
import { HOLD_WHO } from "@/lib/outward/words";

/**
 * The answers are the site page's own actions, bound to what this body drew. Turning a site on, and a
 * change to where it answers, are a manager's; anyone else may send it back.
 */

const bare = (act: () => Promise<unknown>): Call => ({ shape: "bare", act: act as Extract<Call, { shape: "bare" }>["act"] });
const form = (act: (prev: never, form: FormData) => Promise<unknown>): Call => ({ shape: "form", act: act as unknown as Extract<Call, { shape: "form" }>["act"], fields: {} });

type Row = { label: string; now?: string; asked: string; picture?: string };

function Body({ item, rows }: { item: WaitingItem; rows: Row[] }) {
  const parts = rows.map((r) => ({ label: r.label, was: r.now, now: r.asked, picture: r.picture }));
  return <ReviewBody item={item} thing={<ReviewParts groups={[{ rows: parts }]} />} />;
}

export const siteReviews: AreaReviews = {
  site: async (db, user, item) => {
    const site = await getSite(db, item.id);
    if (!site || site.archivedAt) return null;
    const person = user.kind !== "agent";
    const manage = canManage(user);
    const held = await openSiteChange(db, site.id);
    // Each testimonial a wall names is shown as the public reads it.
    const names = await releaseNames(db, site, (held?.change as Record<string, unknown> | undefined) ?? null);
    if (held) {
      const where = held.fields.some((f) => f === "origins" || f === "privacyUrl");
      // Every field the release is bound to: what changes first, then the rest as it stands.
      const rows: Row[] = siteReleaseRows(site, held.change as Record<string, unknown>, names).map((r) => ({ label: r.label, ...(r.changed ? { now: r.now } : {}), asked: r.asked, ...(r.picture?.asked ? { picture: r.picture.asked } : {}) }));
      const popupOn = held.fields.includes("popupOn");
      return {
        body: <Body item={item} rows={rows} />,
        decision: person
          ? {
              confirm: RELEASE_SAYS.siteChange(popupOn),
              blocked: where && !manage ? `${HOLD_WHO.managersRelease}: it changes where the site answers.` : null,
              release: bare(releaseSiteChangeAction.bind(null, site.id, held.id, siteChangeFingerprint(held, site))),
              done: { words: "Released. Your website shows it now." },
              sendBack: form(sendBackSiteChangeAction.bind(null, site.id, held.id)),
              sendBackDone: "Sent back. The site stays as it is.",
              reason: true,
              reasonMax: SEND_BACK_MAX,
            }
          : null,
        readOnly: null,
      };
    }
    if (!site.switchedOffAt || !site.askedAt) return null;
    const fp = siteAskFingerprint(site);
    // Every field turning it on is bound to: a pop-up that is on opens the moment the site is.
    const rows: Row[] = siteReleaseRows(site, null, names).map((r) => ({ label: r.label, asked: r.asked, ...(r.picture?.asked ? { picture: r.picture.asked } : {}) }));
    return {
      body: <Body item={item} rows={rows} />,
      decision: person
        ? {
            confirm: RELEASE_SAYS.siteOn,
            blocked: manage ? null : `${HOLD_WHO.managersRelease}.`,
            release: bare(turnOnSiteAction.bind(null, site.id, fp)),
            done: { words: "Turned on." },
            sendBack: form(answerSiteAskAction.bind(null, site.id, fp)),
            sendBackDone: "Sent back. It stays switched off.",
            reason: true,
            reasonMax: SEND_BACK_MAX,
          }
        : null,
      readOnly: null,
    };
  },
};
