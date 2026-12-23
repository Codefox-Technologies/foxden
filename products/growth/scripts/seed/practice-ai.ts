import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { and, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { aiMode } from "@/lib/ai/client";
import { env } from "@/lib/config/env";
import { campaigns, images, mentions, socialAccounts, studioRoutines, studioRuns } from "@/lib/db/schema";
import { createDraft } from "@/lib/studio/drafts";
import { createPostDraft } from "@/lib/studio/post-drafts";
import { createPageDraft } from "@/lib/studio/page-drafts";
import { createBlogPostDraft } from "@/lib/studio/blog-post-drafts";
import { makeImage } from "@/lib/studio/images";
import { createRoutine, runRoutine } from "@/lib/studio/routines";
import { useDraft } from "@/lib/studio/use";
import { updateCampaign } from "@/lib/campaigns/campaigns";
import { releaseCampaign } from "@/lib/campaigns/release";
import { startAiRun } from "@/lib/listening/ai-runs";
import { runAiRead } from "@/lib/listening/read";
import { suggestReply } from "@/lib/listening/suggest";
import { type SeedCtx, ZONE } from "./ctx";

/**
 * Growth's own functions run here against the practice AI (`AI_FAKE_DIR`). Each ask carries a fixed
 * request id (or is found by its name), so a second run finds what the first made. With the practice AI
 * off nothing here runs: a real model is never called by a seed.
 */
const PICTURE = "Pallets on new racking in a long aisle, late afternoon sun across the floor, a job just finished";
const ROUTINE = "Weekly site news, first draft";
const ASSISTANT_CAMPAIGN = "Spring open day, drafted by your agent";
/** None of them a person's face. */
const PHOTOS = ["aisle.jpg", "goods-in.jpg", "cold-store.jpg", "inspection.jpg", "winter-floor.jpg", "trade-counter.jpg"];

function said(what: string, r: object): boolean {
  if ("error" in r) {
    console.warn(`practice AI, ${what}: ${(r as { error: string }).error}`);
    return false;
  }
  return true;
}

export async function seedPracticeAi({ db, tamsin, agent, topics, now }: SeedCtx): Promise<void> {
  if (aiMode() !== "practice") {
    console.log("The practice AI is off (AI_FAKE_DIR unset, or a gateway is connected): its part of the demo is skipped.");
    return;
  }
  // In its own folder: it reads nothing outside it.
  const dir = join(env().AI_FAKE_DIR!, "photos");
  mkdirSync(dir, { recursive: true });
  for (const p of PHOTOS) if (!existsSync(join(dir, p))) copyFileSync(join(__dirname, "photos", p), join(dir, p));

  said(
    "email draft",
    await createDraft(db, tamsin, { brief: "Our 2027 price book is out. Trade customers get it first, with the new mezzanine range and the cold store racking in it. Ask us for a copy.", requestId: "seedpai-email-1" }, { via: "screen" }),
  );

  const accounts = await db.select({ id: socialAccounts.id, network: socialAccounts.network }).from(socialAccounts).where(and(isNull(socialAccounts.ownerId), eq(socialAccounts.state, "connected")));
  const three = accounts.filter((a, i) => accounts.findIndex((b) => b.network === a.network) === i).slice(0, 3);
  if (three.length) {
    said(
      "post draft",
      await createPostDraft(db, tamsin, { brief: "Bay of the week: a cold store at Harrow Foods, racked in two days. Every beam labelled and checked before the first pallet went in.", accountIds: three.map((a) => a.id), requestId: "seedpai-post-1" }, { via: "screen" }),
    );
  }

  said("page draft", await createPageDraft(db, tamsin, { brief: "A page for racking inspections: why a yearly check matters, what our inspectors look at, and how to book one.", requestId: "seedpai-page-1" }, { via: "screen" }));
  said("blog post draft", await createBlogPostDraft(db, tamsin, { brief: "How we racked a cold store at Harrow Foods in two days. The doors stayed shut, the floor stayed cold, and every beam was labelled.", requestId: "seedpai-blog-1" }, { via: "screen" }));

  if (!(await db.select({ id: images.id }).from(images).where(eq(images.aiPrompt, PICTURE)).limit(1)).length) {
    said("picture", await makeImage(db, tamsin, { description: PICTURE, shape: "wide", requestId: "seedpai-picture-1" }));
  }

  const [found] = await db.select().from(studioRoutines).where(and(eq(studioRoutines.ownerId, tamsin.id), eq(studioRoutines.name, ROUTINE))).limit(1);
  const routine =
    found ??
    (await createRoutine(db, tamsin, { name: ROUTINE, brief: "This week on site: the jobs we finished, what lands next week, and one tip from the fitters.", when: { kind: "weekly", weekday: 1, time: "08:00" }, timeZone: ZONE }));
  if (said("routine", routine) && "id" in routine) {
    const ran = await db.select({ id: studioRuns.id }).from(studioRuns).where(eq(studioRuns.routineId, routine.id)).limit(1);
    if (!ran.length) await runRoutine(db, { routineId: routine.id, trigger: "person", slot: "seedpai-first-run" });
  }

  for (let i = 0; i < 4; i++) {
    const run = await startAiRun(db, now);
    if (!run) break;
    await runAiRead(db, run.runId, { now });
  }

  const offered = await db
    .select({ id: mentions.id })
    .from(mentions)
    .where(and(isNotNull(mentions.words), eq(mentions.inInbox, true), sql`${mentions.wordsUntil} > now()`))
    .orderBy(desc(mentions.heardAt))
    .limit(6);
  let suggested = 0;
  for (const m of offered) {
    if (suggested >= 2) break;
    const r = await suggestReply(db, tamsin, m.id, { requestId: `seedpai-reply-${m.id}`.slice(0, 64) }, "screen");
    if (!("error" in r)) suggested += 1;
  }

  if (!(await db.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.name, ASSISTANT_CAMPAIGN)).limit(1)).length) {
    const draft = await createDraft(db, agent, { brief: "The spring open day is on Saturday 14 March. Come and walk the aisles, see the racking demo and meet the fitters.", requestId: "seedpai-agent-1" }, { via: "tool" });
    if (said("the agent's draft", draft) && "id" in draft) {
      const used = await useDraft(db, agent, draft.id, { as: "campaign", subjectIndex: 1, name: ASSISTANT_CAMPAIGN });
      if (said("the agent's campaign", used) && "target" in used) {
        const ready = await updateCampaign(db, agent, used.target.id, { topicId: topics.events, audience: "topic" });
        if (said("the agent's campaign, its audience", ready)) said("the agent's ask to send", await releaseCampaign(db, agent, used.target.id, { via: "tool", note: "Drafted in the studio from the open day's brief. It goes to everyone on Events once you send it." }));
      }
    }
  }
}
