import NextLink from "next/link";
import { Link } from "@/packages/brand/react/Link";
import { StoryCard } from "@/packages/brand/react/StoryCard";
import type { AdAccountPlatform } from "@/lib/db/schema";
import type { AudiencePreview } from "@/lib/paid/audiences";
import { RULE_WORDS } from "@/lib/paid/words";

const COMPANY: Record<AdAccountPlatform, string> = { google: "Google", meta: "Meta", linkedin: "LinkedIn", microsoft: "Microsoft" };
const n = (v: number) => v.toLocaleString("en-GB");

/** The same counts the start dialog and `preview_ad_audience` read (`previewAudience`). Client-safe. */
const STOPPED_TAIL: Record<"paused" | "removed", string> = {
  paused: "Nobody more is sent until it resumes.",
  removed: "Nobody more is sent: it was taken off the platforms.",
};

export function AudienceStory({
  story,
  segment,
  matched,
  stopped,
}: {
  story: AudiencePreview;
  segment: { id: string; name: string };
  matched?: Array<{ platform: AdAccountPlatform; words: string }>;
  /** The story speaks of who was sent, and says nobody more goes. */
  stopped?: "paused" | "removed";
}) {
  const leftOut = Math.max(0, story.inSegment - story.willSend - story.notAsked);
  const allowed = story.inSegment - story.notAsked - story.saidNo - story.doNotMail - story.noAddress - story.archived - story.region;
  const people = (ads: string, words: string) => (
    <Link asChild>
      <NextLink href={`/contacts?segment=${encodeURIComponent(segment.id)}&ads=${ads}`}>{words}</NextLink>
    </Link>
  );
  const chips = [
    ...(story.notAsked ? [{ value: n(story.notAsked), label: "not asked yet" }] : []),
    ...(story.saidNo ? [{ value: n(story.saidNo), label: "said no" }] : []),
    ...(story.doNotMail ? [{ value: n(story.doNotMail), label: "on Do not mail" }] : []),
    ...(story.archived ? [{ value: n(story.archived), label: "archived" }] : []),
    ...(story.noAddress ? [{ value: n(story.noAddress), label: "with no address" }] : []),
    ...(story.region ? [{ value: n(story.region), label: "in the EEA, the UK or Switzerland, left out without a yes" }] : []),
    ...(Object.entries(story.notNamedFor) as Array<[AdAccountPlatform, number]>).map(([p, c]) => ({ value: n(c), label: `agreed before ${COMPANY[p]} was named` })),
    ...(Object.entries(story.yesOnlyFor) as Array<[AdAccountPlatform, number]>).map(([p, c]) => ({ value: n(c), label: `not asked, which ${COMPANY[p]} needs a yes for` })),
    ...(story.heldForPerson ? [{ value: n(story.heldForPerson), label: "changed by a tool, waiting for a person" }] : []),
    ...(story.unusable ? [{ value: n(story.unusable), label: "with an address the platforms cannot use" }] : []),
    ...(story.companies?.personal ? [{ value: n(story.companies.personal), label: "personal addresses, no company" }] : []),
  ];
  const verb = stopped ? `were sent before it was ${stopped}` : "will be sent";
  const headline = story.companies
    ? `${n(story.companies.companies)} ${story.companies.companies === 1 ? "company" : "companies"} from the ${n(story.inSegment)} people in the segment ${verb}.`
    : `${n(story.willSend)} of the ${n(story.inSegment)} people in the segment ${verb}.`;
  return (
    <div className="growth-ads-story">
      <StoryCard
        kicker={stopped ? "Who was sent" : "Who will be sent"}
        headline={headline}
        headingLevel={2}
        people={{ clicked: story.willSend, opened: story.notAsked, notYet: leftOut }}
        keyLabels={{ clicked: stopped ? "Sent" : "Will be sent", opened: "Not asked yet", notYet: "Left out" }}
        peopleLabel={`${n(story.inSegment)} people in ${segment.name}: ${n(story.willSend)} ${stopped ? "sent" : "will be sent"}, ${n(story.notAsked)} not asked yet, ${n(leftOut)} left out`}
        chips={chips}
        steps={
          allowed !== story.willSend || matched?.length
            ? [...(allowed !== story.willSend ? [{ value: n(Math.max(0, allowed)), label: "allowed ads" }] : []), ...(matched ?? []).map((m) => ({ value: COMPANY[m.platform], label: m.words }))]
            : undefined
        }
      />
      <p className="growth-muted growth-ads-ask-more">
        {stopped ? `${STOPPED_TAIL[stopped]} ` : null}
        {RULE_WORDS[story.rule].sent}
        {story.region || Object.keys(story.notNamedFor).length || Object.keys(story.yesOnlyFor).length
          ? " Some of them are left out by a switch of yours or a platform's own rule, as the chips above say."
          : ""}{" "}
        The rule is yours, on{" "}
        <Link asChild>
          <NextLink href="/settings/privacy#ads">Settings, Privacy</NextLink>
        </Link>
        .
      </p>
      {story.notAsked || story.saidNo ? (
        <p className="growth-muted growth-ads-ask-more">
          See who{" "}
          {story.notAsked ? people("not_asked", "was not asked yet") : null}
          {story.notAsked && story.saidNo ? " and who " : null}
          {story.saidNo ? people("no", "said no") : null}.
        </p>
      ) : null}
      {story.notAsked || Object.keys(story.yesOnlyFor).length ? (
        <p className="growth-muted growth-ads-ask-more">
          Ask more people: turn on Ask about ads on your forms (
          <Link asChild>
            <NextLink href="/settings/privacy#ads">Settings, Privacy</NextLink>
          </Link>
          ), or link to your preferences page in your next newsletter.
        </p>
      ) : null}
    </div>
  );
}
