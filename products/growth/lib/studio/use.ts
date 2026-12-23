import { and, eq, inArray } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import type { User } from "@/lib/auth/session";
import { createCampaign } from "@/lib/campaigns/campaigns";
import type { Db } from "@/lib/db/client";
import { socialAccounts, studioDrafts } from "@/lib/db/schema";
import { createTemplate } from "@/lib/design/templates";
import { createPost, updatePost } from "@/lib/social/posts";
import type { DraftRow } from "./drafts";
import { markUsed } from "./place";
import { seriesRow, weekHasPost } from "./gaps";
import { BLOG_POST_DRAFT_REFUSE, DRAFT_REFUSE, JOURNEY_DRAFT_REFUSE, PAGE_DRAFT_REFUSE, POST_DRAFT_REFUSE } from "./words";
import { updateJourneyEmail } from "@/lib/journeys/drafts";
import { createPage } from "@/lib/pages/pages";
import { createBlogPost } from "@/lib/blog/posts";
import { UNTITLED_POST } from "@/lib/blog/words";

/**
 * A draft goes into the thing it was made for through that thing's own function and checks, never around them, as a
 * draft of that thing; and becomes used in the same transaction, so a draft is used once. Nothing here schedules,
 * publishes, releases or sends.
 */
export type UseAs = "campaign" | "template" | "post" | "series_post" | "page" | "journey_email" | "blog_post";

export interface UseInput {
  as?: unknown;
  subjectIndex?: unknown;
  name?: unknown;
  postId?: unknown;
  version?: unknown;
  revision?: unknown;
  slug?: unknown;
  timeZone?: unknown;
}

export interface Used {
  draft: DraftRow;
  target: { kind: "campaign" | "template" | "post" | "page" | "journey_email" | "blog_post"; id: string; name: string; stepId?: string };
  said?: string | null;
}

let faultAfterTarget: (() => void) | null = null;
/** Tests only: a failure after the thing is made and before the draft is marked used. */
export function setUseFaultForTests(fault: (() => void) | null): void {
  faultAfterTarget = fault;
}

const KIND_OF_AS: Record<UseAs, DraftRow["kind"]> = { campaign: "email", template: "email", journey_email: "email", post: "post", series_post: "post", page: "page", blog_post: "blog_post" };
const AS: readonly UseAs[] = ["campaign", "template", "post", "series_post", "page", "journey_email", "blog_post"];

export async function useDraft(db: Db, by: User, id: string, input: UseInput): Promise<Refused | Used> {
  if (!AS.includes(input.as as UseAs)) return { error: DRAFT_REFUSE.as };
  const as = input.as as UseAs;
  const subjectIndex = input.subjectIndex === undefined || input.subjectIndex === null ? undefined : Number(input.subjectIndex);
  try {
    return await db.transaction(async (tx) => {
      const [draft] = await tx.select().from(studioDrafts).where(and(eq(studioDrafts.id, id), eq(studioDrafts.madeFor, by.id))).for("update").limit(1);
      if (!draft) return { error: DRAFT_REFUSE.notFound };
      if (draft.state !== "ready") return { error: draft.state === "used" ? DRAFT_REFUSE.used : DRAFT_REFUSE.discarded };
      if (KIND_OF_AS[as] !== draft.kind) return { error: DRAFT_REFUSE.kind(draft.kind) };
      const name = input.name === undefined || input.name === "" ? undefined : input.name;
      const inTx = tx as unknown as Db;
      if (as === "campaign" || as === "template") {
        if (draft.target.place === "journey_email") return { error: DRAFT_REFUSE.kind("email") };
        // Made inside this transaction (a savepoint), so it and the draft's use stand or fall together.
        const made =
          as === "campaign"
            ? await createCampaign(inTx, by, { from: { kind: "studio", draftId: draft.id, subjectIndex }, name })
            : subjectIndex !== undefined && (!Number.isInteger(subjectIndex) || subjectIndex < 1 || subjectIndex > Math.max(1, draft.subjects.length))
              ? { error: DRAFT_REFUSE.subject(draft.subjects.length) }
              : await createTemplate(inTx, by, { name: name ?? draft.name, description: draft.subjects[(subjectIndex ?? 1) - 1]?.subject ?? "", document: draft.document! });
        if ("error" in made) return made;
        faultAfterTarget?.();
        const used = await markUsed(tx, by, draft.id, { kind: as, id: made.id });
        return { draft: used, target: { kind: as, id: made.id, name: made.name } };
      }
      if (as === "post") {
        const p = draft.post!;
        const versions = Object.fromEntries(Object.entries(p.versions).map(([n, text]) => [n, { text: text ?? "" }]));
        if (input.postId !== undefined && input.postId !== null && input.postId !== "") {
          const version = input.version === undefined || input.version === null ? undefined : Number(input.version);
          const done = await updatePost(inTx, by, String(input.postId), { text: p.text, versions, link: p.link }, { version });
          if ("error" in done) return done;
          faultAfterTarget?.();
          const used = await markUsed(tx, by, draft.id, { kind: "post", id: done.post.id });
          return { draft: used, target: { kind: "post", id: done.post.id, name: done.post.name }, said: done.said };
        }
        const owners = p.accounts.length ? await tx.select({ ownerId: socialAccounts.ownerId }).from(socialAccounts).where(inArray(socialAccounts.id, p.accounts)) : [];
        const whose = owners.length && owners.every((o) => o.ownerId === by.id) ? "me" : "company";
        const made = await createPost(inTx, by, { whose, name: name ?? draft.name, text: p.text, versions, link: p.link, accountIds: p.accounts });
        if ("error" in made) return made;
        faultAfterTarget?.();
        const used = await markUsed(tx, by, draft.id, { kind: "post", id: made.id });
        return { draft: used, target: { kind: "post", id: made.id, name: made.name }, said: null };
      }
      if (as === "journey_email") {
        const t = draft.target;
        if (t.place !== "journey_email") return { error: JOURNEY_DRAFT_REFUSE.notJourneyDraft };
        const pick = subjectIndex ?? 1;
        if (draft.subjects.length && (!Number.isInteger(pick) || pick < 1 || pick > draft.subjects.length)) return { error: DRAFT_REFUSE.subject(draft.subjects.length) };
        const chosen = draft.subjects[pick - 1];
        // Through the journey's own save: its revision checked, its draft version changed, never the live one.
        const done = await updateJourneyEmail(inTx, by, t.journey_id, t.step_id, { revision: input.revision, document: draft.document!, ...(chosen ? { subject: chosen.subject, preheader: chosen.preview } : {}) });
        if ("error" in done) return done;
        faultAfterTarget?.();
        const used = await markUsed(tx, by, draft.id, { kind: "journey_email", id: t.journey_id, step_id: t.step_id });
        return { draft: used, target: { kind: "journey_email", id: t.journey_id, name: done.journey.name, stepId: t.step_id } };
      }
      if (as === "page") {
        if (draft.target.place === "page_block") return { error: PAGE_DRAFT_REFUSE.blockInBuilder };
        const made = await createPage(inTx, by, { name: name ?? draft.name, document: draft.page!.document, ...(input.slug !== undefined && input.slug !== "" ? { slug: input.slug } : {}) });
        if ("error" in made) return made;
        faultAfterTarget?.();
        const used = await markUsed(tx, by, draft.id, { kind: "page", id: made.id });
        return { draft: used, target: { kind: "page", id: made.id, name: made.name } };
      }
      if (as === "blog_post") {
        // Only ever a new post: a post_id would be ignored and a second post made, told as done.
        if (input.postId !== undefined && input.postId !== null && input.postId !== "") return { error: BLOG_POST_DRAFT_REFUSE.postId };
        if (name !== undefined && typeof name !== "string") return { error: BLOG_POST_DRAFT_REFUSE.name };
        // Inside this transaction (a savepoint). Signed by the person who made it a post, unless the draft already names
        // someone.
        const doc = draft.blogPost!.document;
        const byline = !doc.head.byline.name && by.kind === "person" ? { ...doc.head.byline, name: (by.name ?? "").slice(0, 80) } : doc.head.byline;
        const made = await createBlogPost(inTx, by, {
          document: { ...doc, head: { ...doc.head, byline } },
          ...(name !== undefined ? { headline: name } : {}),
          ...(input.slug !== undefined && input.slug !== "" ? { slug: input.slug } : {}),
          from: { kind: "studio", draftId: draft.id },
        });
        if ("error" in made) return made;
        faultAfterTarget?.();
        const used = await markUsed(tx, by, draft.id, { kind: "blog_post", id: made.id });
        return { draft: used, target: { kind: "blog_post", id: made.id, name: made.headline || UNTITLED_POST } };
      }
      if (as === "series_post") {
        const t = draft.target;
        if (t.place !== "series_gap") return { error: POST_DRAFT_REFUSE.notGapDraft };
        const zone = t.zone ?? "UTC";
        if (new Date(t.at).getTime() <= Date.now()) return { error: POST_DRAFT_REFUSE.passed };
        // A post filled the week since it was drafted: the draft does not go on top of it.
        if (await weekHasPost(tx, t.series_id, t.day, zone)) return { error: POST_DRAFT_REFUSE.weekFilled };
        const series = await seriesRow(tx, t.series_id);
        if (!series) return { error: POST_DRAFT_REFUSE.noSeries };
        const p = draft.post!;
        const owners = p.accounts.length ? await tx.select({ ownerId: socialAccounts.ownerId }).from(socialAccounts).where(inArray(socialAccounts.id, p.accounts)) : [];
        const whose = owners.length && owners.every((o) => o.ownerId === by.id) ? "me" : "company";
        const versions = Object.fromEntries(Object.entries(p.versions).map(([n, text]) => [n, { text: text ?? "" }]));
        const made = await createPost(inTx, by, { whose, name: name ?? draft.name, text: p.text, versions, link: p.link, accountIds: p.accounts, publishAt: t.at, series: series.name });
        if ("error" in made) return made;
        faultAfterTarget?.();
        const used = await markUsed(tx, by, draft.id, { kind: "post", id: made.id }, { place: "series_gap" });
        return { draft: used, target: { kind: "post", id: made.id, name: made.name }, said: null };
      }
      return { error: DRAFT_REFUSE.as };
    });
  } catch (err) {
    if (faultAfterTarget && err instanceof Error && err.message === "fault for tests") return { error: "fault for tests" };
    throw err;
  }
}
