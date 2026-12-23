import type { Metadata } from "next";
import { HEAD } from "@/lib/brand/head";
import NextLink from "next/link";
import { notFound } from "next/navigation";
import { Chip } from "@/packages/brand/react/controls";
import { CopyRow, Facts, SectionHead } from "@/packages/brand/react/Frame";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Alert } from "@/packages/brand/react/Notice";
import { FeaturedSwitch, QuotableTick, WaitingWords, WithdrawTestimonial } from "@/components/feedback/TestimonialControls";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { contacts } from "@/lib/db/schema";
import { agreementLink, attributionOf, getTestimonial } from "@/lib/feedback/testimonials";
import { SOURCE_COPY_TESTIMONIAL, TESTIMONIAL_COPY, TESTIMONIAL_STATE_COPY } from "@/lib/feedback/words";
import { eq } from "drizzle-orm";
import { featureTestimonialAction, markQuotableAction, saveTestimonialWordsAction, withdrawTestimonialAction } from "../../actions";
import { getStudioSettings } from "@/lib/studio/settings";
// Drawn only while Corsac is connected.
import { ReleaseCard } from "@/components/studio/ReleaseCard";
import { nameBoxOf, releaseView } from "@/lib/studio/corsac/releases";
import { checkReleaseAction, requestReleaseAction } from "@/app/(app)/studio/releases/actions";
import { PageHead } from "@/components/shell/PageHead";
import { Avatar } from "@/packages/brand/react/Avatar";
import "@/components/feedback/feedback.css";

export const metadata: Metadata = { title: "Testimonial" };
export const dynamic = "force-dynamic";

const day = (at: Date) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(at);

/**
 * The evidence of the agreement (the wording, the time, the page, the request) is shown to a person who can
 * manage the app, never in a tool's answer.
 */
export default async function TestimonialPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const db = getDb();
  const t = await getTestimonial(db, id);
  if (!t) notFound();
  const [contact] = t.contactId ? await db.select({ id: contacts.id, email: contacts.email, first: contacts.firstName, last: contacts.lastName }).from(contacts).where(eq(contacts.id, t.contactId)).limit(1) : [];
  const by = attributionOf(t);
  const manager = canManage(user);
  const state = TESTIMONIAL_STATE_COPY[t.state];
  const release = await releaseView(db, t);
  // The default way to quote a customer is a person's tick; Settings, Writing can ask for their own agreement instead.
  const needsRelease = (await getStudioSettings(db)).quotesNeedRelease;

  const from =
    t.campaignId ? (
      <Link asChild>
        <NextLink href={`/campaigns/${t.campaignId}`}>{SOURCE_COPY_TESTIMONIAL[t.source]}</NextLink>
      </Link>
    ) : (
      SOURCE_COPY_TESTIMONIAL[t.source]
    );

  const about = [
    ...(t.authorName && t.authorName !== t.shownAs ? [{ label: "Name", value: t.authorName }] : []),
    ...(!t.shownAs ? [{ label: "Shown as", value: "Anonymous" }] : []),
    // Whether the quote is linked to a contact is always said: a quote added by hand may name someone who is one.
    { label: "Contact", value: contact ? <Link asChild><NextLink href={`/contacts/${contact.id}`}>{[contact.first, contact.last].filter(Boolean).join(" ") || contact.email}</NextLink></Link> : <span className="growth-muted">Not a contact</span> },
    ...(typeof from === "string" ? [] : [{ label: "From", value: from }]),
  ];

  return (
    <>
      <PageHead composition="record"
        title={t.shownAs ? `In ${t.shownAs}${t.shownAs.endsWith("s") ? "'" : "'s"} words` : "A customer's words"}
        description={`${SOURCE_COPY_TESTIMONIAL[t.source]}. ${t.state === "agreed" && t.agreedAt ? `Agreed on ${day(t.agreedAt)}; their words cannot change.` : t.state === "withdrawn" && t.withdrawnAt ? `Withdrawn on ${day(t.withdrawnAt)}.` : needsRelease ? "Waiting for their agreement: their words may not be used yet." : "Waiting: their words may not be used until someone ticks We may quote them, or they agree on their link."}`}
        state={
          <span className="growth-chips">
            <Chip tone={state.tone}>{state.label}</Chip>
            {t.featured ? <Chip tone="accent">Featured</Chip> : null}
          </span>
        }
        actions={
          t.state !== "withdrawn" ? (
            <>
              {t.state === "agreed" ? <FeaturedSwitch compact featured={t.featured} disabled={false} set={featureTestimonialAction.bind(null, t.id)} /> : null}
              <WithdrawTestimonial action={withdrawTestimonialAction.bind(null, t.id)} />
            </>
          ) : undefined
        }
      />
      <div className="growth-body">
        {t.state === "withdrawn" && t.withdrawnAt ? <Alert tone="warning">{TESTIMONIAL_COPY.withdrawnAlert(day(t.withdrawnAt))}</Alert> : null}
        <div className="growth-columns">
          <section className="growth-stack" aria-label={t.state === "waiting" ? "Their words, waiting for their agreement" : t.state === "withdrawn" ? "Their words, withdrawn" : "Their words, as agreed"}>
            <blockquote className="growth-pull" data-state={t.state}>
              <p>{t.text}</p>
              {by ? (
                <footer>
                  {t.shownAs ? <Avatar name={t.shownAs} person={t.contactId ?? t.id} size="md" /> : null}
                  {by}
                </footer>
              ) : null}
            </blockquote>
            {t.state === "waiting" ? <p className="growth-muted">You can feature it once they agree.</p> : null}
          </section>
          <section className="growth-stack" aria-labelledby="testimonial-about">
            <SectionHead id="testimonial-about" title="About them" />
            <Facts items={about} />
          </section>
        </div>
        {t.state === "waiting" && !needsRelease && user.kind === "person" && !release?.releases.some((r) => r.state === "sending" || r.state === "sent") ? (
          <section className="growth-stack growth-feedback-section" aria-labelledby="testimonial-tick">
            <SectionHead id="testimonial-tick" title={TESTIMONIAL_COPY.tickTitle} />
            <QuotableTick action={markQuotableAction.bind(null, t.id)} />
          </section>
        ) : null}
        {t.state === "waiting" ? (
          <section className="growth-stack growth-feedback-section growth-feedback-measure" aria-labelledby="testimonial-ask">
            <SectionHead id="testimonial-ask" title="Ask for their agreement" aside={TESTIMONIAL_COPY.linkHint} />
            <CopyRow label="Their agreement link" value={agreementLink(t.id)} />
            <WaitingWords action={saveTestimonialWordsAction.bind(null, t.id)} values={{ text: t.text, authorName: t.authorName, detail: t.authorDetail }} />
          </section>
        ) : null}
        {release ? (
          <ReleaseCard
            releases={release.releases}
            canSend={release.canSend}
            why={release.why}
            defaults={{ name: contact ? [contact.first, contact.last].filter(Boolean).join(" ") || t.authorName : t.authorName, email: "" }}
            knownEmail={release.knownEmail}
            practice={release.practice}
            request={requestReleaseAction.bind(null, t.id)}
            check={checkReleaseAction.bind(null, t.id)}
          />
        ) : null}
        {manager && t.evidence.length ? (
          <section className="growth-stack growth-feedback-section" aria-labelledby="testimonial-evidence">
            <SectionHead id="testimonial-evidence" title="Their agreement" aside={`Kept as evidence, as they gave it, each step in order: nothing here is ever changed. Only people who can manage ${HEAD.place} see this.`} />
              <div className="growth-stack">
                {t.evidence.map((e, i) => (
                  <Facts
                    key={i}
                    items={
                      e.kind === "click"
                        ? [
                            { label: "Agreed", value: <LocalTime at={e.at} format="datetime" /> },
                            { label: "The words they agreed to", value: e.wording },
                            { label: "Where", value: e.page === "survey" ? "A survey's quote box" : e.page === "agreement_link" ? "The agreement link" : "Your own page, from a review request" },
                            { label: "Address", value: e.ip ?? "Not kept" },
                            { label: "Browser", value: e.user_agent ?? "Not kept" },
                            ...(e.staff_cookie ? [{ label: "Note", value: "A session cookie of the team's was in the browser, signing nobody in." }] : []),
                          ]
                        : e.kind === "person"
                          ? [
                              { label: "Ticked", value: <LocalTime at={e.at} format="datetime" /> },
                              { label: "By", value: e.by_name },
                              { label: "What they ticked", value: e.wording },
                              { label: "The words then", value: e.text === t.text ? "The words quoted above" : e.text },
                            ]
                        : e.kind === "signed"
                          ? [
                              { label: "Signed", value: <LocalTime at={e.at} format="datetime" /> },
                              { label: "The words locked in it", value: e.text === t.text ? "The words quoted above" : e.text },
                              { label: "The name locked in it", value: nameBoxOf(e.shown_as, e.detail) },
                              { label: "Where", value: `A signed release: ${e.wording}` },
                              { label: "Signed by", value: `${e.signer_name}, ${e.signer_email}` },
                              ...(e.typed_by ? [{ label: "Address", value: "Typed on this page: none was held for them" }] : []),
                              { label: "Document", value: e.document_id },
                            ]
                          : [
                            { label: "Withdrawn", value: <LocalTime at={e.at} format="datetime" /> },
                            { label: "How", value: e.via === "page" ? "By them, on their page" : `On their behalf: ${e.note ?? ""}` },
                            ...(e.via === "page" ? [{ label: "Address", value: e.ip ?? "Not kept" }] : []),
                          ]
                    }
                  />
                ))}
              </div>
          </section>
        ) : null}
      </div>
    </>
  );
}
