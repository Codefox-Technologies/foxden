import type { ReactNode } from "react";
import { Avatar } from "@/packages/brand/react/Avatar";
import { Icon } from "@/packages/brand/react/icons";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { NetworkMarks, type Channel } from "@/components/moments/NetworkMarks";
import { askKey, KIND_WORDS, reviewHref } from "@/components/outward/WaitingForYou";
import { requestPreviews } from "@/components/outward/Previews";
import { AskThumb, PhotoThumb } from "@/components/review/Thumbs";
import { When } from "@/components/review/When";
import { audienceSummary } from "@/lib/audience/summary";
import { stoppedByThemselves } from "@/lib/campaigns/stopped";
import type { User } from "@/lib/auth/session";
import type { Db } from "@/lib/db/client";
import { waitingLooks, weekAhead, type WaitingLook } from "@/lib/home/brief";
import { startSteps } from "@/lib/home/start";
import { draftsToFinish } from "@/lib/home/drafts";
import { homeStory, leadOf, turnOrder } from "@/lib/home/story";
import { inboxOpenForViewer } from "@/lib/inbox/queues";
import { waitingPerson } from "@/lib/home/person";
import { planOwners } from "@/lib/plans/choices";
import { homeCampaigns } from "@/lib/plans/home";
import { mayReadRevenue } from "@/lib/revenue/revenue";
import { waitingForPeople } from "@/lib/outward/registry";
import type { WaitingItem } from "@/lib/outward/types";
import { calendarFaces } from "@/lib/social/calendar-faces";
import { listDrafts } from "@/lib/studio/drafts";
import type { TurnAsk } from "./YourTurn";
import { NEXT_SHOWN } from "./OutNext";

/** Drawn ready behind the first, so releasing one shows the next at once; the list has every one. */
const TURNS_READY = 4;

export async function loadHome(db: Db, user: User, now: Date) {
  const [summary, waiting, start, ahead, story, answers, drafts, unfinished, stopped, campaigns, person, people, money] = await Promise.all([
    audienceSummary(db),
    waitingForPeople(db, user),
    startSteps(db, user, true),
    weekAhead(db, user, now),
    homeStory(db, user, now),
    inboxOpenForViewer(db, user),
    listDrafts(db, user, { state: "ready", via: ["routine", "tool"], limit: 5 }),
    draftsToFinish(db, user),
    stoppedByThemselves(db),
    homeCampaigns(db, user, now),
    waitingPerson(db, user),
    planOwners(db),
    mayReadRevenue(db, user),
  ]);
  const scheduled = ahead.week.filter((i) => i.state === "scheduled");
  const next = (scheduled.length ? scheduled : ahead.next ? [ahead.next] : []).slice(0, NEXT_SHOWN);
  const turns = turnOrder(waiting, now);
  const ready = turns.slice(0, TURNS_READY);
  const [looks, previews, faces] = await Promise.all([waitingLooks(db, waiting), requestPreviews(db, user, ready), calendarFaces(db, user, [...next, ...unfinished])]);
  return {
    contacts: summary.contacts,
    // The only ask of this person's stands in Your turn, so the list below does not say it twice.
    listed: !person && turns.length === 1 ? waiting.filter((i) => i !== turns[0]) : waiting,
    looks,
    start,
    story,
    lead: leadOf(story),
    next,
    goingOut: ahead.goingOut,
    faces,
    turnIds: turns.map(askKey),
    asks: ready.map((item) => turnAsk(item, looks.get(askKey(item)), previews.get(askKey(item)))),
    hand: waiting.filter((i) => i.byHand),
    answers,
    drafts: drafts.length,
    unfinished,
    stopped,
    campaigns,
    person,
    people,
    money,
  };
}

export type HomeData = Awaited<ReturnType<typeof loadHome>>;

function PostPreview({ words, look }: { words: string; look?: WaitingLook }) {
  const nets = (look?.networks ?? []) as Channel[];
  return (
    <span className="growth-turn-post">
      {nets.length ? <NetworkMarks channels={nets} size="lg" /> : null}
      <span>{words}</span>
      {look?.picture ? <PhotoThumb src={look.picture} /> : null}
    </span>
  );
}

function turnAsk(item: WaitingItem, look: WaitingLook | undefined, preview: ReactNode): TurnAsk {
  return {
    id: askKey(item),
    href: reviewHref(item),
    title: item.title,
    what: (
      <>
        {KIND_WORDS[item.kind]}
        {item.askedFor ? (
          <>
            {" for "}
            <When at={item.askedFor} />
          </>
        ) : null}
      </>
    ),
    who: (
      <>
        {item.askedBy && !item.askedBy.agent ? <Avatar name={item.askedBy.name} size="xs" /> : <Icon name={item.heldBy ? "clock" : "sparkles"} size={14} />}
        <span>
          {item.heldBy ? "Held" : `${item.askedBy?.name ?? "An agent"} asked`} <LocalTime at={item.askedAt} format="relative" />
        </span>
      </>
    ),
    preview:
      item.kind === "post" || item.kind === "reply" ? (
        <PostPreview words={item.detail || item.title} look={look} />
      ) : (
        (preview ?? <AskThumb kind={item.kind} picture={look?.picture} subject={look?.subject ?? item.title} words={item.detail} held={Boolean(item.heldBy)} />)
      ),
  };
}
