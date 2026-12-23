import type { Metadata } from "next";
import NextLink from "next/link";
import { notFound } from "next/navigation";
import { inArray } from "drizzle-orm";
import { textParam } from "@codefox/shared/list/params.ts";
import { Avatar } from "@/packages/brand/react/Avatar";
import { FromApp } from "@/packages/brand/react/OtherApp";
import { Chip } from "@/packages/brand/react/controls";
import { Facts, SectionHead } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { DetailLayout } from "@/packages/brand/react/Layouts";
import { HowTheyFound } from "@/components/results/HowTheyFound";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Tag } from "@/packages/brand/react/Marks";
import { Alert } from "@/packages/brand/react/Notice";
import { consentHistory, topicStates } from "@/lib/audience/consent";
import { contactName, getContact } from "@/lib/audience/contacts";
import { fennecLiftOf, suppressionOf } from "@/lib/audience/suppressions";
import { BASIS_COPY, CONSENT_SOURCE_COPY, faceName, NOT_MAILABLE_COPY, REASON_COPY, SOURCE_COPY, STATE_COPY } from "@/lib/audience/words";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { contactEmails } from "@/lib/campaigns/overview";
import { FeedbackContactCard } from "@/components/feedback/ContactCard";
import { JourneysContactCard } from "@/components/journeys/ContactCard";
import { contactOutreachEvents } from "@/components/outbound/ContactOutreachEmails";
import { journeyConsentWords } from "@/lib/journeys/words";
import { AdsContactCard } from "@/components/paid/ContactCard";
import { GuidesContactCard } from "@/components/guides/ContactCard";
import { ContactTimeline } from "@/components/scoring/ContactTimeline";
import { ScoringContactCard } from "@/components/scoring/ContactCard";
import { signupEvidenceOf, topicNamesOf } from "@/lib/forms/forms";
import { SIGNUP_BLOCK_COPY, SIGNUP_STATE_COPY } from "@/lib/forms/words";
import { RECIPIENT_STATE_COPY, SKIP_COPY } from "@/lib/campaigns/words";
import { getDb } from "@/lib/db/client";
import type { SkipReason } from "@/lib/db/schema";
import { OPENED_AT_LEAST } from "@/lib/tracking/words";
import { imports } from "@/lib/db/schema";
import { fennecUrlOf, isMirrored } from "@/lib/fennec/owned";
import { linked } from "@/lib/fennec/state";
import { managedInFennec } from "@/lib/fennec/words";
import { addToFennecAction, archiveContactsAction, doNotMailContactAction, editContactAction, eraseContactAction, subscriptionAction } from "../actions";
import { AddToFennec } from "./AddToFennec";
import { ContactActions, EditContact, TopicControl } from "./ContactControls";
import { languagesNow } from "@/lib/languages/now";
import { contactLanguageChoice, contactLanguageWords } from "@/lib/languages/contact";
import { HEAD } from "@/lib/brand/head";
import { PageHead } from "@/components/shell/PageHead";
import { TimesInTimeline } from "@/components/shell/TimesInTimeline";
import "@/components/audience/audience.css";

/** How a contact came to be here, as the head's glance line says it after the day they joined. */
const JOINED_HOW = { added: "Added by hand on", import: "Imported on", form: "Signed up on", fennec: "From Customers since", guide: "Asked for a guide on" } as const;

export const metadata: Metadata = { title: "Contact" };
export const dynamic = "force-dynamic";

const KIND_WORDS = { subscribed: "Subscribed to", unsubscribed: "Unsubscribed from", confirmed: "Confirmed their sign-up to", pending: "Asked to join" } as const;

/** Where a sign-up was made, and how its consent was given, in words. */
const PAGE_WORDS = {
  hosted: "On the form's own page",
  embed: "On a website, in the form's frame",
  site: "On a website's own form",
  page: "On one of your web pages",
  pampas: "Through a form",
  post: "On one of your blog posts",
  script: "On your website, through its script",
  popup: "In your website's pop-up",
} as const;
const BECAUSE_WORDS: Record<string, string> = {
  unsubscribed: "they had unsubscribed before",
  left_topic: "they had left a topic they chose",
  quick: "the form was sent faster than a person types",
  ads_no: "they had said no to ads, and the form said yes",
};

/**
 * One contact: their score, how they found the company, everything they did in one timeline, their details and attributes, tags, each topic with its state, whether it may be mailed and the control
 * that changes it, the consent history (who, when, how and the wording), whether the address is on the do-not-mail
 * list and why, and Erase for a person who can manage Growth. A contact mirrored from Fennec says so, links to the
 * person there, and keeps its name, address, company and archive as Fennec has them (no Archive or Erase here, but Erase
 * once Fennec no longer has them).
 */
export default async function ContactPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const db = getDb();
  const contact = await getContact(db, id);
  if (!contact) notFound();
  const [states, history, suppression, emails, signups] = await Promise.all([topicStates(db, id), consentHistory(db, id), suppressionOf(db, contact.email), contactEmails(db, id), signupEvidenceOf(db, id)]);
  const [signupTopics, outreach] = await Promise.all([topicNamesOf(db, signups.flatMap((s) => s.topicIds)), contactOutreachEvents(id, user.email)]);
  const manage = canManage(user);
  // The imports the history names, for the member's own words about where the list came from.
  const importIds = [...new Set(history.map((e) => e.evidence.import_id).filter((x): x is string => typeof x === "string"))];
  const statements = new Map(
    (importIds.length ? await db.select({ id: imports.id, statement: imports.sourceStatement }).from(imports).where(inArray(imports.id, importIds)) : []).map((i) => [i.id, i.statement]),
  );
  const name = contactName(contact);
  const live = suppression && !suppression.removedAt ? suppression : null;
  // Mirrored from Fennec: Fennec owns its name, address, company and archive, and they are changed there.
  const mirrored = isMirrored(contact);
  const fennecUrl = mirrored ? fennecUrlOf(contact) : null;
  const contactActs = {
    contactId: id,
    email: contact.email,
    archived: Boolean(contact.archivedAt),
    suppressed: Boolean(live),
    canErase: canManage(user),
    managed: mirrored,
    gone: mirrored && contact.fennecGoneAt !== null,
    archive: archiveContactsAction,
    doNotMail: doNotMailContactAction,
    erase: eraseContactAction,
  };
  const fennec = contact.fennecRecord;
  // Round C's languages: their own language, shown once the company writes in more than one (or they said one).
  const languages = await languagesNow(db);
  const languageChoice = contactLanguageChoice(languages, contact.language);

  const details = [
    { label: "Name", value: [contact.firstName, contact.lastName].filter(Boolean).join(" ") || "Not given" },
    ...(languages.on.length > 1 || contact.language ? [{ label: "Language", value: contactLanguageWords(languages, contact.language) }] : []),
    {
      label: "How they arrived",
      value:
        contact.source === "import" && contact.sourceDetail ? (
          <Link asChild><NextLink href={`/contacts/imports/${contact.sourceDetail}`}>{SOURCE_COPY.import}</NextLink></Link>
        ) : contact.source === "form" && contact.sourceDetail ? (
          <Link asChild><NextLink href={`/forms/${contact.sourceDetail}`}>{SOURCE_COPY.form}</NextLink></Link>
        ) : contact.source === "guide" && contact.sourceDetail ? (
          <Link asChild><NextLink href={`/guides/${contact.sourceDetail}`}>{SOURCE_COPY.guide}</NextLink></Link>
        ) : (
          SOURCE_COPY[contact.source]
        ),
    },
    { label: "Added", value: <LocalTime at={contact.createdAt} format="date" /> },
    { label: "Changed", value: <LocalTime at={contact.updatedAt} format="relative" /> },
  ];
  const attributes = Object.entries(contact.attributes);
  // Who they are at a glance, under their name (the design's head): when they joined and how, the topics they hear,
  // and what came of the emails sent to them.
  const subscribedTo = states.filter((t) => t.state === "subscribed").length;
  const delivered = emails.filter((e) => e.sentAt).length;
  const skippedBy = new Map<string, typeof emails>();
  // Keyed by the words, so two reasons said alike (no permission on record) are one line.
  for (const e of emails) if (!e.sentAt && !e.heldUntil && e.skipReason) {
    const words = SKIP_COPY[e.skipReason as SkipReason];
    skippedBy.set(words, [...(skippedBy.get(words) ?? []), e]);
  }
  const skippedTogether = new Map([...skippedBy].filter(([, held]) => held.length > 1));
  const opened = emails.filter((e) => e.opens > 0).length;
  // The record's timelines say the zone once: above the first of them that has events.
  const emailsTimed = emails.length + outreach.length > 0;
  const glance = [
    { key: "joined", icon: <Icon name="calendar" size={14} />, label: <span>{JOINED_HOW[contact.source]} <LocalTime at={contact.createdAt} format="date" /></span> },
    { key: "topics", icon: <Icon name="list-checks" size={14} />, label: subscribedTo ? `Subscribed to ${subscribedTo === 1 ? "one topic" : `${subscribedTo} topics`}` : "On no topic" },
    ...(emails.length ? [{ key: "emails", icon: <Icon name="mail" size={14} />, label: `${delivered === 1 ? "One email" : `${delivered} emails`} sent${opened ? `, at least ${opened} opened` : ""}` }] : []),
  ];

  return (
    <>
      <PageHead composition="record" className="growth-person-head"
        back={{ href: "/contacts", label: "Contacts" }}
        // A contact with no name reads as the list reads them: the part before the @ as the title, and the whole
        // address under it, so the head never wraps an address at its @ in title size.
        title={name === contact.email && contact.email.lastIndexOf("@") > 0 ? contact.email.slice(0, contact.email.lastIndexOf("@")) : name}
        description={
          <span className="growth-person-identity">
            {contact.company && <b>{contact.company}</b>}
            <span>{contact.email}</span>
            {fennecUrl ? (
              <FromApp app="fennec" href={fennecUrl}>Open in Customers</FromApp>
            ) : null}
          </span>
        }
        meta={glance}
        state={
          <span className="growth-chips">
            {mirrored ? <FromApp app="fennec">Managed in Customers</FromApp> : null}
            {contact.archivedAt ? <Chip tone="quiet">Archived</Chip> : null}
            {live ? (
              <Chip tone="danger" icon={<Icon name="ban" size={12} />}>
                Do not mail
              </Chip>
            ) : null}
          </span>
        }
        actions={
          // Each its own head action, so a phone folds Add to Fennec, Archive and Do not mail behind More and keeps Edit,
          // the last and the primary, in sight. Erase is the page's last line, where a More holding one item stood.
          <>
            {linked() && !mirrored && !contact.archivedAt ? (
              <AddToFennec contact={{ firstName: contact.firstName, lastName: contact.lastName, company: contact.company }} action={addToFennecAction.bind(null, id)} />
            ) : null}
            {mirrored ? null : <ContactActions part="archive" {...contactActs} />}
            {live ? null : <ContactActions part="doNotMail" {...contactActs} />}
            <EditContact
              contact={{ email: contact.email, firstName: contact.firstName, lastName: contact.lastName, company: contact.company, language: contact.language, tags: contact.tags, attributes: contact.attributes }}
              action={editContactAction.bind(null, id)}
              managed={mirrored ? { sentence: managedInFennec(fennecUrl), url: fennecUrl } : null}
              languages={languageChoice}
            />
          </>
        }
      >
        <span className="growth-record-face"><Avatar name={faceName(name)} person={id} size="xl" /></span>
      </PageHead>
      <div className="growth-body growth-contact-record">
        <div className="growth-person-overview">
          <ScoringContactCard contactId={id} name={name} user={user} />
          <HowTheyFound contactId={id} user={user} />
        </div>
        <DetailLayout
          asideTitle="About this contact"
          asideTitleHidden
          main={
            <div className="growth-record-sections">
              <ContactTimeline contactId={id} show={textParam(query.show)} before={textParam(query.before)} />
              <section className="growth-stack">
                <SectionHead title="Topics" aside={subscribedTo ? undefined : "On no topic yet."} />
                  {states.length === 0 ? (
                    <p className="growth-muted">
                      There are no topics yet. <Link asChild><NextLink href="/topics">Add one on the Topics page</NextLink></Link>.
                    </p>
                  ) : (
                    <ul className="growth-topic-list" aria-label="Topics">
                      {/* What they hear first; "Not subscribed" is what Subscribe already says, so it has no chip. */}
                      {[...states].sort((a, b) => Number(b.state === "subscribed") - Number(a.state === "subscribed")).map((t) => (
                        <li key={t.topicId} className="growth-topic">
                          <div className="growth-topic-name">
                            <strong>{t.topic}</strong>
                            {/* Said only where the chip does not: a topic that reaches everyone, or a reason they are not mailed. */}
                            {t.mailable.mailable ? (
                              t.state === "subscribed" ? null : <span className="growth-muted">May be mailed: this topic reaches everyone who has not unsubscribed from it.</span>
                            ) : (t.mailable.why ?? "not_subscribed") === "not_subscribed" ? null : (
                              <span className="growth-muted">{NOT_MAILABLE_COPY[t.mailable.why ?? "not_subscribed"]}</span>
                            )}
                            {/* The reader's own choice has no control here: said under the topic, not in the control's place. */}
                            {t.theirs ? (
                              <span className="growth-muted">{t.state === "pending" ? "Their own click on the link subscribes them." : "Only they can come back, from an email's own links or a sign-up form."}</span>
                            ) : null}
                          </div>
                          <span className="growth-chips">
                            {t.state === "none" && !t.theirs ? null : (
                              <Chip size="sm" tone={t.state === "subscribed" ? "success" : t.state === "unsubscribed" ? "warning" : "quiet"}>
                                {t.state === "subscribed" && t.basis === "customer" ? "Subscribed as a customer" : STATE_COPY[t.state]}
                              </Chip>
                            )}
                            {t.since ? (
                              <span className="growth-muted">
                                since <LocalTime at={t.since} format="date" />
                              </span>
                            ) : null}
                          </span>
                          {t.theirs ? null : (
                            <TopicControl contactId={id} topicId={t.topicId} topic={t.topic} subscribed={t.state === "subscribed"} action={subscriptionAction} />
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
              </section>
              <section className="growth-stack">
                <SectionHead title="Emails, calls and messages" />
                  {/* Campaigns and outreach in one timeline, newest first by day, each marked with its channel. */}
                  <TimesInTimeline
                    groupBy="day"
                    empty={<p className="growth-muted">No email yet. Each email sent to them shows here, with whether it was delivered and opened.</p>}
                    events={[
                      // Campaigns held back for the same reason are one line with their names, not a row each saying it again.
                      ...[...skippedTogether].map(([words, held]) => ({
                        key: `skipped-${words}`,
                        at: new Date(Math.max(...held.map((e) => new Date(e.queuedAt).getTime()))),
                        icon: <Icon name="mail" />,
                        title: (
                          <span className="growth-chips">
                            {`${held.length} campaigns`}
                            <Chip size="sm" tone={RECIPIENT_STATE_COPY[held[0]!.state].tone}>
                              {RECIPIENT_STATE_COPY[held[0]!.state].label}
                            </Chip>
                          </span>
                        ),
                        children: (
                          <span>
                            {`${words}: `}
                            {held.map((e, i) => (
                              <span key={e.campaignId}>
                                {i ? ", " : null}
                                <Link asChild>
                                  <NextLink href={`/campaigns/${e.campaignId}`}>{e.name}</NextLink>
                                </Link>
                              </span>
                            ))}
                            .
                          </span>
                        ),
                      })),
                      ...emails.filter((e) => !(e.skipReason && !e.sentAt && !e.heldUntil && skippedTogether.has(SKIP_COPY[e.skipReason as SkipReason]))).map((e) => ({
                        key: `campaign-${e.campaignId}`,
                        at: e.sentAt ?? e.heldUntil ?? e.queuedAt,
                        ahead: !e.sentAt && Boolean(e.heldUntil),
                        icon: <Icon name="mail" />,
                        title: (
                          <span className="growth-chips">
                            <Link asChild>
                              <NextLink href={`/campaigns/${e.campaignId}`}>{e.name}</NextLink>
                            </Link>
                            <Chip size="sm" tone={RECIPIENT_STATE_COPY[e.state].tone}>
                              {RECIPIENT_STATE_COPY[e.state].label}
                            </Chip>
                            {e.clicks > 0 ? (
                              <Chip size="sm" tone={e.clicks > e.autoClicks ? "accent" : "quiet"}>
                                {e.clicks > e.autoClicks ? (e.clicks === 1 ? "Clicked once" : `Clicked ${e.clicks} times`) : "Early clicks only"}
                              </Chip>
                            ) : null}
                            {e.opens > 0 ? <Chip size="sm" tone="info">{OPENED_AT_LEAST}</Chip> : null}
                            {e.unsubscribedAt ? <Chip size="sm" tone="warning">Unsubscribed from it</Chip> : null}
                            {!e.tracked && e.sentAt ? <Chip size="sm" tone="quiet">Not tracked</Chip> : null}
                          </span>
                        ),
                        children: [
                          e.sentAt ? null : e.skipReason ? `Not sent: ${SKIP_COPY[e.skipReason as SkipReason].toLowerCase()}` : e.heldUntil ? "Waiting for the frequency cap" : null,
                          e.links.length ? `Clicked ${e.links.map((l) => l.words || l.destination).join(", ")}` : null,
                          e.subject ? `"${e.subject}"` : null,
                        ]
                          .filter(Boolean)
                          .join(". ") || undefined,
                      })),
                      ...outreach,
                    ].sort((x, y) => new Date(y.at).getTime() - new Date(x.at).getTime())}
                  />
              </section>
              {/* Release 2's areas: the journeys they are in, then what they answered. */}
              <JourneysContactCard contactId={id} />
              <FeedbackContactCard contactId={id} />
              {/* The paid area: whether they said yes to ads, and how. */}
              <AdsContactCard contactId={id} who={name} />
              {/* The blog area's: the guides they asked for. */}
              <GuidesContactCard contactId={id} />
              {signups.length ? (
                <section className="growth-stack">
                  <SectionHead title="Sign-ups" aside="Each form they signed up on, with what was kept as proof." />
                    <TimesInTimeline
                      groupBy="day"
                      zone={!emailsTimed}
                      events={signups.map((s) => ({
                        key: s.id,
                        at: s.createdAt,
                        title: (
                          <span className="growth-chips">
                            <Link asChild>
                              <NextLink href={`/forms/${s.formId}`}>{s.formName}</NextLink>
                            </Link>
                            <Chip size="sm" tone={SIGNUP_STATE_COPY[s.state].tone}>
                              {SIGNUP_STATE_COPY[s.state].label}
                            </Chip>
                            {s.notMailable ? <span className="growth-muted">{SIGNUP_BLOCK_COPY[s.notMailable]}</span> : null}
                          </span>
                        ),
                        fold: true,
                        foldLabel: "Details",
                        children: (
                          <span className="growth-stack-tight">
                            <Facts
                              columns={2}
                              items={[
                                { label: "Signed up", value: <LocalTime at={s.createdAt} format="datetime" /> },
                                { label: "Confirmed", value: s.confirmedAt ? <LocalTime at={s.confirmedAt} format="datetime" /> : s.state === "expired" ? "No: the link ran out" : "Not yet" },
                                { label: "Topics", value: s.topicIds.map((t) => signupTopics.get(t) ?? "a topic no longer here").join(", ") },
                                {
                                  label: "How",
                                  value:
                                    s.evidence.confirmation === "off"
                                      ? "At once: the form does not confirm by email"
                                      : s.evidence.confirmation === "email_link"
                                        ? "At once: a link in your own email named them, and they typed that same address"
                                        : s.evidence.confirm_because
                                        ? `By email, because ${BECAUSE_WORDS[s.evidence.confirm_because] ?? "it was asked"}`
                                        : "By email, with the link sent to this address",
                                },
                                ...(s.evidence.agreed_by ? [{ label: "Agreed by", value: s.evidence.agreed_by === "tick" ? "Ticking the box beside the wording" : "Pressing the button under the wording" }] : []),
                                { label: "Where", value: PAGE_WORDS[s.evidence.page] ?? "On a form" },
                                // Round B step 12: what the form kept of the page's address.
                                ...(s.evidence.params && Object.keys(s.evidence.params).length
                                  ? [{ label: "From the page's address", value: Object.entries(s.evidence.params).map(([k, v]) => `${k}: ${v.value}`).join(", ") }]
                                  : []),
                                ...(manage
                                  ? [
                                      { label: "Request's address", value: s.evidence.ip ?? (s.state === "expired" ? "Cleared when the link ran out" : "Not known") },
                                      { label: "Browser", value: s.evidence.user_agent ? <span className="growth-signup-agent">{s.evidence.user_agent}</span> : s.state === "expired" ? "Cleared when the link ran out" : "Not known" },
                                    ]
                                  : []),
                              ]}
                            />
                            <span className="growth-stack-tight">
                              <span className="growth-muted">The wording they agreed to</span>
                              <q>{s.evidence.wording}</q>
                            </span>
                            {manage ? null : <span className="growth-muted">The request&apos;s address and browser are kept too; a person who can manage {HEAD.place} sees them.</span>}
                          </span>
                        ),
                      }))}
                    />
                </section>
              ) : null}
              <section className="growth-stack">
                <SectionHead title="Consent history" aside="Every subscribe and unsubscribe, as it was recorded." />
                  <TimesInTimeline
                    groupBy="day"
                    zone={!emailsTimed && !signups.length}
                    empty="Nothing recorded yet: they have not been subscribed to a topic, nor left one."
                    events={history.map((e) => {
                      const importId = typeof e.evidence.import_id === "string" ? e.evidence.import_id : null;
                      const statement = importId ? statements.get(importId) : null;
                      const lines = [
                        e.kind === "unsubscribed" ? null : `Why: ${BASIS_COPY[e.basis]}.`,
                        e.source === "journey" ? `How: ${journeyConsentWords(e.evidence)}.` : `How: ${CONSENT_SOURCE_COPY[e.source]}${typeof e.evidence.file === "string" ? ` (${e.evidence.file})` : ""}.`,
                      ].filter(Boolean);
                      // The times Mailchimp's export recorded (its own, in UTC), drawn on the reader's clock like every other.
                      const mailchimp = (
                        [
                          ["Signed up", e.evidence.optin_time],
                          ["Confirmed", e.evidence.confirm_time],
                          ["Left", e.evidence.unsub_time],
                        ] as const
                      ).flatMap(([word, raw]) => {
                        const at = typeof raw === "string" ? mailchimpInstant(raw) : null;
                        return at ? [{ word, at }] : [];
                      });
                      return {
                        key: e.id,
                        at: e.at,
                        tone: e.kind === "unsubscribed" ? "danger" : "success",
                        title: `${KIND_WORDS[e.kind]} ${e.topic}`,
                        // A person or an agent wears a face; a form or an import is said once, in How, not as initials.
                        by: e.by ? (e.by.agent ? `${e.by.name} (an agent)` : e.by.name) : undefined,
                        children: (
                          <span className="growth-stack-tight">
                            <span>
                              {lines.join(" ")}
                              {mailchimp.map((t) => (
                                <span key={t.word}>
                                  {" "}
                                  {t.word} <LocalTime at={t.at} format="datetime" zone={false} />.
                                </span>
                              ))}
                            </span>
                            {typeof e.evidence.wording === "string" ? <q>{e.evidence.wording}</q> : null}
                            {statement ? (
                              <span>
                                Where the list came from: <q>{statement}</q>
                              </span>
                            ) : null}
                          </span>
                        ),
                      } as const;
                    })}
                  />
              </section>
              {canManage(user) && (!mirrored || contact.fennecGoneAt !== null) ? (
                <section className="growth-record-erase">
                  <p className="growth-muted">When someone asks you to forget them, Erase deletes their details, subscriptions and consent history for good.</p>
                  <ContactActions part="erase" {...contactActs} />
                </section>
              ) : null}
            </div>
          }
          aside={
            <div className="growth-record-sections">
              {mirrored ? (
                <section className="growth-stack">
                  <SectionHead title="In Customers" />
                    <div className="growth-stack">
                      <p className="growth-muted growth-small">
                        Their name, address and company come from Customers, and are changed there. Their tags, attributes, topics and consent are
                        kept here.
                      </p>
                      <Facts
                        items={[
                          ...(fennec?.jobTitle ? [{ label: "Job title", value: fennec.jobTitle }] : []),
                          ...(fennec?.leadSource ? [{ label: "Lead source", value: fennec.leadSource }] : []),
                          {
                            label: "Email in Customers",
                            value: fennec?.unsubscribedAt ? (
                              <>
                                Unsubscribed <LocalTime at={fennec.unsubscribedAt} format="date" />
                              </>
                            ) : (
                              "Not unsubscribed"
                            ),
                          },
                          ...(fennec?.updatedAt ? [{ label: "Changed in Customers", value: <LocalTime at={fennec.updatedAt} format="relative" /> }] : []),
                        ]}
                      />
                    </div>
                </section>
              ) : null}
              {live ? (
                <Alert tone="danger" title={REASON_COPY[live.reason]}>
                  This address is never mailed, whatever its subscriptions say. On the list since <LocalTime at={live.createdAt} format="date" />
                  {live.note ? <>: {live.note}</> : "."}{" "}
                  {fennecLiftOf(live).words}{" "}
                  <Link asChild>
                    <NextLink href={`/do-not-mail?q=${encodeURIComponent(contact.normalizedEmail)}`}>See it on the list</NextLink>
                  </Link>
                </Alert>
              ) : null}
              <section className="growth-stack">
                <SectionHead title="Details" />
                  {/* Tags and an import's other columns sit with the details: a box each held one chip or nothing. */}
                  <Facts
                    items={[
                      ...details,
                      ...(contact.tags.length
                        ? [{ label: "Tags", value: <span className="growth-chips">{contact.tags.map((t) => <Tag key={t}>{t}</Tag>)}</span> }]
                        : []),
                      ...attributes.map(([label, value]) => ({ label, value })),
                    ]}
                  />
              </section>
            </div>
          }
        />
      </div>
    </>
  );
}

/** A time as Mailchimp's export writes it ("2025-03-04 10:22:11", in UTC), or null when it is not one. */
function mailchimpInstant(raw: string): Date | null {
  const at = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(raw.trim()) ? new Date(`${raw.trim().replace(" ", "T")}Z`) : null;
  return at && !Number.isNaN(at.getTime()) ? at : null;
}
