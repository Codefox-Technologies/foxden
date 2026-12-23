import type { Metadata } from "next";
import { EmptyState } from "@/packages/brand/react/feedback";
import { SectionHead } from "@/packages/brand/react/Frame";
import { IdentCell, Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { SiteMark } from "@/components/feedback/SiteMark";
import { AskForReviews, ReviewSiteActions, ReviewSiteDialog } from "@/components/feedback/ReviewSiteDialog";
import { canManage, MANAGE_REFUSAL, requirePageUser } from "@/lib/auth/require";
import { companyName } from "@/lib/company/name";
import { getDb } from "@/lib/db/client";
import { listReviewSites, reviewRequests, sitesInUse } from "@/lib/feedback/reviews";
import { liveSurveyLinks } from "@/lib/feedback/surveys";
import { SurveysOn } from "@/components/feedback/SurveysOn";
import { ownPageDefaults, REVIEW_COPY, SITE_COPY } from "@/lib/feedback/words";
import { addSiteAction, addTestimonialAction, askForReviewsAction, removeSiteAction, saveSiteAction, turnOffSurveyLinkAction } from "./actions";
import { sql } from "drizzle-orm";
import { textParam } from "@codefox/shared/list/params.ts";
import { AddTestimonial } from "@/components/feedback/TestimonialControls";
import { TestimonialsCard, testimonialFilterOf } from "@/components/feedback/TestimonialsCard";
import { listTestimonials } from "@/lib/feedback/testimonials";
import { LinkSentence, type LinkSentencePart } from "@/packages/brand/react/LinkSentence";
import "@/components/feedback/feedback.css";
import { newestReleaseStates } from "@/lib/studio/corsac/releases";
import { PageHead } from "@/components/shell/PageHead";

export const metadata: Metadata = { title: "Reviews" };
export const dynamic = "force-dynamic";

const shortLink = (url: string) => {
  try {
    const u = new URL(url);
    const path = u.pathname.length > 24 ? `${u.pathname.slice(0, 24)}…` : u.pathname;
    return `${u.hostname}${path === "/" ? "" : path}`;
  } catch {
    return url;
  }
};

/** Every review request goes to everyone alike, and the page always says why. */
export default async function ReviewsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const manager = canManage(await requirePageUser());
  const db = getDb();
  const query = await searchParams;
  const filter = testimonialFilterOf(textParam(query.show) || "agreed");
  const said = await listTestimonials(db, { filter, after: textParam(query.after) || null, limit: 25 });
  const anyTestimonial = said.rows.length > 0 || (await listTestimonials(db, { limit: 1 })).rows.length > 0;
  const contactChoices = ((await db.execute(sql`SELECT id, coalesce(nullif(btrim(concat_ws(' ', first_name, last_name)), ''), email) AS name FROM contacts WHERE archived_at IS NULL ORDER BY lower(coalesce(nullif(btrim(concat_ws(' ', first_name, last_name)), ''), email)) LIMIT 500`)) as unknown as Array<{ id: string; name: string }>);
  const [sites, asked, inUse, company, links] = await Promise.all([listReviewSites(db), reviewRequests(db, 1), sitesInUse(db), companyName(db), liveSurveyLinks(db)]);
  const defaults = ownPageDefaults(company);
  const anyInUse = sites.some((x) => inUse.get(x.id)?.length);
  const ownTaken = sites.some((s) => s.kind === "own_page");
  const addSite = (primary = false) => <ReviewSiteDialog mode="add" ownPageDefaults={defaults} ownPageTaken={ownTaken} action={addSiteAction} primary={primary} />;
  const [counts] = (await db.execute(sql`SELECT count(*) FILTER (WHERE state = 'agreed')::int AS agreed, count(*) FILTER (WHERE state = 'agreed' AND featured)::int AS featured FROM testimonials`)) as unknown as Array<{ agreed: number; featured: number }>;
  const last = asked[0];
  const sentence: LinkSentencePart[] = [
    { href: "/reviews#testimonials", count: counts?.agreed ?? 0, words: (counts?.agreed ?? 0) === 1 ? "testimonial you may use" : "testimonials you may use" },
    ...((counts?.featured ?? 0) ? [", ", { href: "/reviews?show=featured#testimonials", count: counts!.featured, words: "featured" }] : []),
    ...(last ? ["; your last ask went to ", { href: `/campaigns/${last.campaignId}`, count: last.asked, words: last.asked === 1 ? "person" : "people" }, "."] : ["."]),
  ];
  const ask = <AskForReviews sites={sites.map((s) => ({ id: s.id, name: s.name }))} action={askForReviewsAction} disabledReason={sites.length === 0 ? "Add a place to ask for reviews first." : undefined} />;

  return (
    <>
      <PageHead title="Reviews" description={<LinkSentence as="span" size="body" parts={sentence} />} actions={sites.length ? ask : undefined} />
      <div className="growth-body">
        {/* With no place to ask yet, nothing can fill the testimonials: one empty state, never three stacked. */}
        {sites.length || anyTestimonial ? (
        <TestimonialsCard
          rows={said.rows}
          filter={filter}
          next={said.next}
          any={anyTestimonial}
          releases={await newestReleaseStates(db, said.rows.map((t) => t.id))}
          href={(f, after) => `/reviews?${new URLSearchParams({ ...(f !== "agreed" ? { show: f } : {}), ...(after ? { after } : {}) }).toString()}#testimonials`}
          add={<AddTestimonial action={addTestimonialAction} contacts={contactChoices} disabledReason={ownTaken ? undefined : "Set up your own page first: it holds the words a customer agrees to."} />}
        />
        ) : null}
        {sites.length === 0 ? (
          <EmptyState headingLevel={2} title={REVIEW_COPY.emptyTitle} hint={REVIEW_COPY.emptyHint} action={addSite(true)} />
        ) : (
          <section className="growth-stack growth-feedback-section" aria-labelledby="reviews-where">
            <SectionHead id="reviews-where" title="Where you ask" aside={anyInUse ? undefined : "No email asks for reviews now."} actions={addSite()} />
            <Table caption="Where you ask" className="growth-lines" embedded stack="line" layout="fixed">
              <THead>
                <Tr>
                  <Th>Site</Th>
                  <Th width={220}>Button</Th>
                  {anyInUse ? <Th width={200}>Used by</Th> : null}
                  <Th width={56}>
                    <span className="fx-sr-only">Actions</span>
                  </Th>
                </Tr>
              </THead>
              <TBody>
                {sites.map((s) => (
                  <Tr key={s.id}>
                    <Td>
                      <IdentCell
                        lead={<SiteMark kind={s.kind} name={s.name} />}
                        title={s.name}
                        sub={s.url ? <span title={s.url}>{shortLink(s.url)}</span> : SITE_COPY[s.kind].label !== s.name ? SITE_COPY[s.kind].label : "Each reader's own page"}
                      />
                    </Td>
                    <Td label="Button">{s.buttonLabel}</Td>
                    {anyInUse ? <Td>{inUse.get(s.id)?.length ? inUse.get(s.id)!.join(", ") : <span className="growth-muted">No email now</span>}</Td> : null}
                    <Td end>
                      <ReviewSiteActions
                        name={s.name}
                        edit={{
                          values: { kind: s.kind, name: s.name, url: s.url ?? "", buttonLabel: s.buttonLabel, prompt: s.prompt ?? defaults.prompt, agreement: s.agreement ?? defaults.agreement },
                          ownPageDefaults: defaults,
                          ownPageTaken: ownTaken,
                          action: saveSiteAction.bind(null, s.id),
                        }}
                        remove={removeSiteAction.bind(null, s.id)}
                        own={s.kind === "own_page"}
                        disabledReason={s.kind === "own_page" && !manager ? MANAGE_REFUSAL : undefined}
                      />
                    </Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          </section>
        )}
        <SurveysOn items={links} line="Anyone with one of these links can still answer. No new survey is made here." turnOff={turnOffSurveyLinkAction} />
      </div>
    </>
  );
}
