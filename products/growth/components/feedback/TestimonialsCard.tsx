import NextLink from "next/link";
import { Avatar } from "@/packages/brand/react/Avatar";
import { Chip } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Pagination } from "@/packages/brand/react/Navigation";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import "./feedback.css";
import { attributionOf, type TestimonialFilter, type TestimonialRow } from "@/lib/feedback/testimonials";
import { SOURCE_COPY_TESTIMONIAL, TESTIMONIAL_COPY, TESTIMONIAL_STATE_COPY } from "@/lib/feedback/words";
import type { ReleaseState } from "@/lib/db/schema";
import { RELEASE_COPY } from "@/lib/studio/corsac/words";
import type { ReactNode } from "react";

/** Four short words, so the row fits a phone; a withdrawn one is in All, with its state. */
export const TESTIMONIAL_FILTERS: ReadonlyArray<{ value: TestimonialFilter; label: string }> = [
  { value: "agreed", label: "Agreed" },
  { value: "featured", label: "Featured" },
  { value: "waiting", label: "Waiting" },
  { value: "all", label: "All" },
];
const READS: readonly TestimonialFilter[] = ["agreed", "featured", "waiting", "withdrawn", "all"];

export const testimonialFilterOf = (raw: unknown): TestimonialFilter => (READS.includes(raw as TestimonialFilter) ? (raw as TestimonialFilter) : "agreed");

export function TestimonialsCard({
  rows,
  filter,
  href,
  next,
  add,
  any,
  releases = {},
}: {
  rows: TestimonialRow[];
  filter: TestimonialFilter;
  href: (f: TestimonialFilter, after?: string) => string;
  next: string | null;
  add: ReactNode;
  any: boolean;
  releases?: Readonly<Record<string, ReleaseState>>;
}) {
  return (
    <section id="testimonials" className="growth-stack" aria-labelledby="growth-testimonials-title">
      <SectionHead id="growth-testimonials-title" title="Testimonials" aside="Customers' words, each kept with their agreement to its use." actions={add} />
      {!any ? (
        <EmptyState bare title="No testimonials yet" hint={TESTIMONIAL_COPY.emptyHint} />
      ) : (
        <>
          <div className="growth-quotes-tools">
            <SegmentedLinks label="Show" size="sm" value={filter} href={(v) => href(v)} options={TESTIMONIAL_FILTERS} />
          </div>
          {rows.length === 0 ? (
            <EmptyState bare filtered title="None here" hint="No testimonial matches this filter." />
          ) : (
            <ul className="growth-quotes" aria-label="Testimonials">
              {rows.map((t) => {
                const who = attributionOf(t);
                return (
                  <li key={t.id} className="growth-quote" data-state={t.state} data-featured={t.featured || undefined}>
                    <NextLink className="growth-quote-words" href={`/reviews/testimonials/${t.id}`}>
                      {t.text}
                    </NextLink>
                    <div className="growth-quote-foot">
                      {/* A customer shown without a name is drawn without initials too. */}
                      {t.shownAs ? (
                        <Avatar name={t.shownAs} person={t.contactId ?? t.id} size="md" />
                      ) : (
                        <span className="growth-quote-anon" aria-hidden="true">
                          <Icon name="user" size={16} />
                        </span>
                      )}
                      <span className="growth-quote-who">
                        <span className="growth-quote-name">{who || "Anonymous"}</span>
                        <span className="growth-quote-from">
                          {SOURCE_COPY_TESTIMONIAL[t.source]}, <LocalTime at={t.updatedAt} format="date" />
                        </span>
                      </span>
                      <span className="growth-quote-state">
                        {filter === "all" || filter === "waiting" || t.state !== "agreed" ? (
                          <Chip size="sm" tone={TESTIMONIAL_STATE_COPY[t.state].tone}>
                            {TESTIMONIAL_STATE_COPY[t.state].label}
                          </Chip>
                        ) : null}
                        {releases[t.id] ? (
                          <Chip size="sm" tone={RELEASE_COPY.tone[releases[t.id]!]}>
                            {RELEASE_COPY.chip(RELEASE_COPY.state[releases[t.id]!])}
                          </Chip>
                        ) : null}
                        {t.featured && filter !== "featured" ? (
                          <Chip size="sm" tone="accent" icon={<Icon name="star" />}>
                            Featured
                          </Chip>
                        ) : null}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {next ? <Pagination from={1} to={rows.length} nextHref={href(filter, next)} /> : null}
        </>
      )}
    </section>
  );
}
