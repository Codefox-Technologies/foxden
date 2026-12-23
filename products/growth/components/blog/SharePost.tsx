"use client";

import NextLink from "next/link";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { buttonClass } from "@/packages/brand/react/controls";
import { NetworkMarks } from "@/components/moments/NetworkMarks";
import { SideSection } from "@/components/pages/SideSection";
import type { NetworkId as SocialNetworkId } from "@/lib/social/networks/types";
import { Icon } from "@/packages/brand/react/icons";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";

export type Share = (prev: ActionState, form: FormData) => Promise<ActionState>;

/** What `shareBlogPost` sets. */
export const plannedWords = (live: boolean) => (live ? "for the next whole hour" : "for an hour after the post goes live");

export function DraftSocialPost({ share, primary }: { share: Share; primary: boolean }) {
  return (
    <ActionForm
      action={share}
      messageAt="start"
      footer={
        <SubmitButton className={buttonClass({ variant: primary ? "primary" : "secondary" })} pendingLabel="Making the draft…">
          <Icon name="share-2" />
          Draft a social post
        </SubmitButton>
      }
    />
  );
}

export function ShareCard({ share, primary, live, calendar, drafted, networks = [] }: { share: Share; primary: boolean; live: boolean; calendar: { at: string; scheduled: boolean }; drafted: ReadonlyArray<{ id: string; name: string; state: string; at: string | null }>; networks?: readonly SocialNetworkId[] }) {
  return (
    <SideSection title="Share it" aside={`A social post draft with the post's link and its card, planned ${plannedWords(live)}. It goes nowhere until someone schedules it.`}>
      {drafted.length ? (
        <section className="growth-stack-tight" aria-labelledby="growth-blog-drafted">
          <h3 id="growth-blog-drafted" className="growth-blog-drafted-head">
            Social posts with its link
          </h3>
          <ul className="growth-blog-drafted">
            {drafted.map((d) => (
              <li key={d.id}>
                <Link asChild>
                  <NextLink href={`/posts/${d.id}`}>{d.name}</NextLink>
                </Link>
                <span className="growth-muted">
                  {d.state}
                  {d.at ? (
                    <>
                      {", "}
                      <LocalTime at={d.at} format="datetime" />
                    </>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <div className="growth-blog-share-row">
        <DraftSocialPost share={share} primary={primary && drafted.length === 0} />
        {networks.length ? (
          <span className="growth-blog-share-nets">
            <NetworkMarks channels={networks.slice(0, 6)} size="lg" label={`Your connected networks: ${networks.length}`} />
            {networks.length > 6 ? <span className="growth-muted">and {networks.length - 6} more</span> : null}
          </span>
        ) : null}
      </div>
      <p className="growth-blog-goes">
        <Icon name="calendar-days" />
        <span className="growth-blog-time">
          {calendar.scheduled ? "On the calendar on the day it goes live" : <>On the calendar on <LocalTime at={calendar.at} format="date" /></>}
        </span>
        <Link asChild>
          <NextLink href={`/calendar?date=${calendar.at.slice(0, 10)}`}>Open the calendar</NextLink>
        </Link>
      </p>
    </SideSection>
  );
}
