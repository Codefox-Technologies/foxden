import type { Metadata } from "next";
import { textParam } from "@codefox/shared/list/params.ts";
import { requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { isDay } from "@/lib/social/calendar-days";
import { draftPostAction, fitPostAction, savePostAction } from "../actions";
import { aiReady } from "@/lib/ai/client";
import { Composer } from "../Composer";
import { composerData, lastPostAccountIds } from "../data";
import { startingAccountIds } from "../start";
import { composerStudio } from "../studio";
import { discardDraftAction, makeImageAction, pickAction, restoreDraftAction } from "@/app/(app)/studio/actions";
import { getStudioSettings } from "@/lib/studio/settings";
import { listVideosAction } from "../video-actions";
import { savePostInPlanAction } from "@/app/(app)/plans/in-plan-actions";

export const metadata: Metadata = { title: "New post" };
export const dynamic = "force-dynamic";

/** From the calendar it is planned at 09:00, or at the hour clicked, on the person's own clock. */
export default async function NewPostPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const query = await searchParams;
  const day = textParam(query.date);
  const time = textParam(query.time);
  const plan = textParam(query.plan);
  const seriesName = textParam(query.series)?.trim().slice(0, 80) || null;
  const [data, studio, helpers, last] = await Promise.all([composerData(getDb(), user), composerStudio(getDb(), user, textParam(query.from)), aiReady("fast"), lastPostAccountIds(getDb(), user)]);
  const planned = isDay(day) && new Date(`${day}T09:00:00Z`).getTime() > Date.now() ? `${day}T09:00:00.000Z` : null;
  const at = isDay(day) && time && /^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? `${day}T${time}` : null;
  const known = seriesName ? data.series.find((s) => s.name.toLowerCase() === seriesName.toLowerCase()) : null;
  const freeAt = textParam(query.at);
  const instant = freeAt && !Number.isNaN(new Date(freeAt).getTime()) && new Date(freeAt).getTime() > Date.now() ? new Date(freeAt).toISOString() : null;
  const wanted = (textParam(query.accounts) ?? "").split(",").filter((id) => data.accounts.some((a) => a.id === id && a.canPost));
  return (
    <Composer
      post={{ id: null, version: 1, whose: "company", name: "", text: "", versions: {}, link: null, media: [], accountIds: wanted.length ? wanted : startingAccountIds(data.accounts, last), publishAt: instant ?? (at ? null : planned), plannedWall: instant ? null : at, series: seriesName ? { name: known?.name ?? seriesName, weekday: known?.weekday ?? null } : null }}
      accounts={data.accounts}
      images={data.images}
      canBeOwn={data.canBeOwn}
      series={data.series}
      faces={data.faces}
      plan={data.plan}
      queue={data.queue}
      save={plan ? savePostInPlanAction.bind(null, plan) : savePostAction}
      studio={studio ? { ...studio, draft: draftPostAction, discard: discardDraftAction, restore: restoreDraftAction, pick: pickAction } : undefined}
      fit={helpers ? fitPostAction : undefined}
      pictures={(await aiReady("image")) ? { make: makeImageAction, say: (await getStudioSettings(getDb())).sayAiPictures } : undefined}
      videos={{ list: listVideosAction }}
    />
  );
}
