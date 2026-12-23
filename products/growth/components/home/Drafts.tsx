import NextLink from "next/link";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { NetworkMarks, type Channel } from "@/components/moments/NetworkMarks";
import { PhotoThumb } from "@/components/review/Thumbs";
import { When } from "@/components/review/When";
import type { CalendarItem } from "@/lib/outward/types";
import type { CalendarFace } from "@/lib/social/calendar-faces";

export function Drafts({ items, faces }: { items: readonly CalendarItem[]; faces: Readonly<Record<string, CalendarFace>> }) {
  return (
    <section aria-labelledby="home-drafts" className="growth-next growth-drafts">
      <SectionHead
        id="home-drafts"
        title="Carry on"
        actions={
          <NextLink className="growth-section-link" href="/calendar?view=week">
            Calendar <Icon name="arrow-right" size={14} />
          </NextLink>
        }
      />
      <ol className="growth-next-row">
        {items.map((item) => {
          const face = faces[`${item.kind}:${item.id}`];
          const picture = face?.picture ?? null;
          const nets = (item.networks ?? []) as Channel[];
          return (
            <li key={`${item.kind}:${item.id}`}>
              <NextLink href={item.href} className="growth-next-card">
                <span className="growth-next-when">
                  Changed <When at={item.at} />
                </span>
                <span className="growth-next-art">
                  {picture ? <PhotoThumb src={picture} /> : <q>{face?.line ?? face?.subject ?? (item.words || item.title)}</q>}
                </span>
                <b>{item.title}</b>
                <span className="growth-next-where">
                  {item.kind === "post" && nets.length ? (
                    <NetworkMarks channels={nets} size="lg" />
                  ) : (
                    <>
                      <Icon name={item.kind === "campaign" ? "mail" : "send"} size={16} /> {item.where}
                    </>
                  )}
                </span>
              </NextLink>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
