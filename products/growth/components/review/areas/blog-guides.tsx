import { inArray } from "drizzle-orm";
import { forms } from "@/lib/db/schema";
import { guideFilesOf } from "@/lib/guides/files";
import { currentFile, getGuide, topicBoxOf } from "@/lib/guides/guides";
import { guideChangeFingerprint, openGuideChange, PART_WORDS, partText, PUBLIC_GUIDE_PARTS, SEND_BACK_MAX } from "@/lib/guides/held-changes";
import { guideAskFingerprint } from "@/lib/guides/switched-off";
import { fileWords } from "@/lib/guides/words";
import { answerGuideAskAction, releaseGuideChangeAction, sendBackGuideChangeAction, turnOnGuideAction } from "@/app/(app)/guides/actions";
import { ReviewBody, ReviewParts, VisitorPreview } from "../ReviewBody";
import type { Call } from "../types";
import type { AreaReviews } from "./index";
import { RELEASE_SAYS } from "@/lib/outward/release-words";

/** The person's answers are the guide page's own actions, bound to what this body drew. */

const bare = (act: () => Promise<unknown>): Call => ({ shape: "bare", act: act as Extract<Call, { shape: "bare" }>["act"] });
const form = (act: (prev: never, form: FormData) => Promise<unknown>): Call => ({ shape: "form", act: act as unknown as Extract<Call, { shape: "form" }>["act"], fields: {} });

export const guideReviews: AreaReviews = {
  guide: async (db, user, item) => {
    const g = await getGuide(db, item.id);
    if (!g || g.archivedAt) return null;
    const decide = user.kind !== "agent";
    const held = await openGuideChange(db, g.id);
    if (held) {
      const files = await guideFilesOf(db, g.id);
      const formIds = [g.formId, (held.change as { formId?: unknown }).formId].filter((x): x is string => typeof x === "string");
      const names = formIds.length ? await db.select({ id: forms.id, name: forms.name }).from(forms).where(inArray(forms.id, formIds)) : [];
      const lookups = { forms: new Map(names.map((f) => [f.id, f.name])), files: new Map(files.map((f) => [f.id, f])) };
      const change = held.change as Record<string, unknown>;
      const all = PUBLIC_GUIDE_PARTS.map((part) => {
        const changed = part in change && JSON.stringify(change[part]) !== JSON.stringify(g[part]);
        return { label: PART_WORDS[part], ...(changed ? { was: partText(part, g[part], lookups) } : {}), now: partText(part, part in change ? change[part] : g[part], lookups) };
      });
      return {
        body: (
          <ReviewBody
            item={item}
            thing={<ReviewParts groups={[{ title: "What changes", rows: all.filter((p) => p.was !== undefined) }, { title: "Stays as it is", rows: all.filter((p) => p.was === undefined) }]} />}
          />
        ),
        decision: decide
          ? {
              confirm: RELEASE_SAYS.guideChange,
              blocked: null,
              release: bare(releaseGuideChangeAction.bind(null, g.id, held.id, guideChangeFingerprint(held, g))),
              done: { words: "Released. Visitors read and get it now." },
              sendBack: form(sendBackGuideChangeAction.bind(null, g.id, held.id)),
              sendBackDone: "Sent back. The guide stays as it is.",
              reason: true,
              reasonMax: SEND_BACK_MAX,
            }
          : null,
        readOnly: null,
      };
    }
    if (!g.switchedOffAt || !g.askedAt) return null;
    const [file, box, files] = await Promise.all([currentFile(db, g), topicBoxOf(db, g.formId), guideFilesOf(db, g.id)]);
    const formNames = g.formId ? await db.select({ id: forms.id, name: forms.name }).from(forms).where(inArray(forms.id, [g.formId])) : [];
    const lookups = { forms: new Map(formNames.map((f) => [f.id, f.name])), files: new Map(files.map((f) => [f.id, f])) };
    // Every part turning it on is bound to, as it stands.
    const stands = PUBLIC_GUIDE_PARTS.map((part) => ({ label: PART_WORDS[part], now: partText(part, g[part], lookups) }));
    const fp = guideAskFingerprint(g);
    return {
      body: (
        <ReviewBody
          item={item}
          thing={
            <VisitorPreview title={g.title}>
              <h4>{g.title}</h4>
              {g.description ? <p>{g.description}</p> : null}
              <span className="growth-review-form-field">
                <span>Email address</span>
                <i />
              </span>
              {g.fields.map((x) => (
                <span key={x.field} className="growth-review-form-field">
                  <span>{x.label}</span>
                  <i />
                </span>
              ))}
              {box ? <p className="growth-review-form-consent">{box.wording}</p> : null}
              <span className="growth-review-form-button">{g.buttonLabel}</span>
              <p className="growth-review-form-topics">{file ? `${file.name}: ${fileWords(file.type, file.bytes)}` : "No file yet: it takes requests once it has one."}</p>
            </VisitorPreview>
          }
          extra={<ReviewParts groups={[{ title: "Its settings", rows: stands }]} />}
        />
      ),
      decision: decide
        ? {
            confirm: RELEASE_SAYS.guideOn(Boolean(file)),
            blocked: null,
            release: bare(turnOnGuideAction.bind(null, g.id, fp)),
            done: { words: "Turned on." },
            sendBack: form(answerGuideAskAction.bind(null, g.id, fp)),
            sendBackDone: "Sent back. It stays switched off.",
            reason: true,
            reasonMax: SEND_BACK_MAX,
          }
        : null,
      readOnly: null,
    };
  },
};
