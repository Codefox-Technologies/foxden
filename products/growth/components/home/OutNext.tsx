import NextLink from "next/link";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { NetworkMarks, type Channel } from "@/components/moments/NetworkMarks";
import { PhotoThumb } from "@/components/review/Thumbs";
import { When } from "@/components/review/When";
import { CALENDAR_KINDS } from "@/lib/social/calendar";
import type { BriefItem } from "@/lib/home/brief";
import type { CalendarFace } from "@/lib/social/calendar-faces";
import { Countdown } from "./Countdown";

const KIND_ICON: Partial<Record<string, Parameters<typeof Icon>[0]["name"]>> = { campaign: "mail", blog_post: "file-text", page: "globe" };

export const NEXT_SHOWN = 4;

export function OutNext({ items, total, faces, now }: { items: readonly BriefItem[]; total: number; faces: Readonly<Record<string, CalendarFace>>; now: Date }) {
  return (
    <section aria-labelledby="home-next" className="growth-next">
      <SectionHead
        id="home-next"
        title="Going out next"
        actions={
          <NextLink className="growth-section-link" href="/calendar?view=week">
            {total > items.length ? `All ${total} this week` : "Calendar"} <Icon name="arrow-right" size={14} />
          </NextLink>
        }
      />
      <ol className="growth-next-row">
        {items.map((item, i) => {
          const face = faces[`${item.kind}:${item.id}`];
          const picture = item.picture ?? face?.picture ?? null;
          const nets = (item.kind === "campaign" ? ["email"] : (item.networks ?? [])) as Channel[];
          const marks = item.kind === "post" && nets.length > 0;
          return (
            <li key={`${item.kind}:${item.id}`} data-first={i === 0 || undefined}>
              <NextLink href={item.href} className="growth-next-card">
                <span className="growth-next-when">
                  {i === 0 ? <Countdown at={item.at.toISOString()} now={now.toISOString()} /> : <When at={item.at} />}
                </span>
                <span className="growth-next-art">
                  {picture ? <PhotoThumb src={picture} /> : <q>{face?.line ?? face?.subject ?? item.title}</q>}
                </span>
                {/* A thing drawn by its own words is not named twice: its name is for a screen reader. */}
                <b className={picture ? undefined : "fx-sr-only"}>{item.title}</b>
                <span className="growth-next-where">
                  {marks ? <NetworkMarks channels={nets} size="lg" /> : <><Icon name={KIND_ICON[item.kind] ?? "send"} size={16} /> {CALENDAR_KINDS.find((k) => k.kind === item.kind)?.label}</>}
                </span>
              </NextLink>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
