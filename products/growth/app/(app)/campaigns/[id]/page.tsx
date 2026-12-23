import { meetingsBooked } from "@/lib/booking/results";
import { BOOKING_WORDS } from "@/lib/booking/words";
import type { Metadata } from "next";
import { ArchiveAsk, ArchiveFact } from "@/components/emails/ArchiveFact";
import { mailServices } from "@/lib/db/schema";
import { FeedbackCampaignCard } from "@/components/feedback/CampaignCard";
import { WhenItWent } from "@/components/watching/WhenItWent";
import { whenItWent } from "@/lib/campaigns/send-hour";
import NextLink from "next/link";
import { notFound, redirect } from "next/navigation";
import { hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { AutoRefresh } from "@/packages/brand/react/AutoRefresh";
import { buttonClass, Chip } from "@/packages/brand/react/controls";
import { Facts, SectionHead } from "@/packages/brand/react/Frame";
import { hasServiceMark, ServiceMark } from "@/packages/brand/react/ServiceMark";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Pagination } from "@/packages/brand/react/Navigation";
import { Alert, Banner, Insight, Progress } from "@/packages/brand/react/Notice";
import { IdentCell, Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { count, figure } from "@/lib/audience/words";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { audienceSplit, blockedSentence, checkCampaign, viewCampaign } from "@/lib/campaigns/campaigns";
import { readCounts } from "@/lib/campaigns/counts";
import { mergeValuesOf } from "@/lib/campaigns/freeze";
import { listRecipients, RECIPIENT_PAGE, standingOf } from "@/lib/campaigns/recipients";
import { audienceWords, people, receiveLabel, RECIPIENT_STATE_COPY, RECIPIENT_STATES, SKIP_COPY, SPLIT_GROUPS, splitTitle, cappedWords, reachWords } from "@/lib/campaigns/words";
import { campaignFingerprint } from "@/lib/campaigns/fingerprint";
import { campaignResults, OUTCOME_COPY, percent, RECIPIENT_OUTCOMES, type RecipientOutcome } from "@/lib/campaigns/results";
import { COUNT_OPENS_COPY, OPENED_AT_LEAST } from "@/lib/tracking/words";
import { getDb } from "@/lib/db/client";
import type { RecipientState, SkipReason } from "@/lib/db/schema";
import { renderEmail } from "@/lib/design/render";
import { env } from "@/lib/config/env";
import { designContext, previewUnsubscribeUrl } from "@/lib/design/context";
import { cancelCampaignAction, duplicateCampaignAction, pauseCampaignAction, pickWinnerAction, releaseWaitingInPlaceAction, resumeCampaignAction, saveCampaignAsTemplateAction, unscheduleCampaignAction, segmentOfOutcomeAction, sendBackInPlaceAction } from "../actions";
import { testSentence } from "@/lib/campaigns/subject-test";
import { archiveLine } from "@/lib/emails/archive-words";
import { CampaignDraft } from "./Draft";
import { WaitingDecision } from "./WaitingDecision";
import { languagesLine, sendLanguages } from "@/lib/campaigns/translations";
import { languagesNow } from "@/lib/languages/now";
import { OutcomeActions, PickWinner } from "./OutcomeActions";
import { ListFilters } from "../ListFilters";
import { CampaignControls } from "./CampaignControls";
import { HEAD } from "@/lib/brand/head";
import { spreadWords } from "@/lib/mail/words";
import { EmailThumb } from "@/components/campaigns/EmailThumb";
import { PageHead } from "@/components/shell/PageHead";
import { aiReady } from "@/lib/ai/client";
import { Icon } from "@/packages/brand/react/icons";
import { AudienceSplitView } from "@/components/campaigns/AudienceSplitView";
import { CampaignMark } from "@/components/campaigns/CampaignMark";
import { CampaignResults } from "@/components/campaigns/CampaignResults";
import { EmailOnPaper } from "@/components/campaigns/EmailOnPaper";
import { NextOutCard } from "@/packages/brand/react/NextOut";
import { failovers, sentThrough } from "@/lib/delivery/sent-through";
import { BAND_WORDS } from "@/lib/delivery/spam/rules";
import "@/components/campaigns/emails.css";

export const metadata: Metadata = { title: "Email" };
export const dynamic = "force-dynamic";

const SKIP_REASONS = Object.keys(SKIP_COPY) as SkipReason[];

export default async function CampaignPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const query = await searchParams;
  const db = getDb();
  const c = await viewCampaign(db, id);
  if (!c) notFound();
  // A journey's email (a carrier) is read on its journey, its step's panel open.
  if (c.journeyId) redirect(`/journeys/${c.journeyId}?step=${c.journeyStepId}`);
  if (c.state === "draft") return <CampaignDraft campaign={c} user={user} query={query} />;
  const asked = SPLIT_GROUPS.find((g) => g.key === textParam(query.group));
  if (asked) redirect(asked.key === "receive" ? `/campaigns/${id}` : hrefWith(`/campaigns/${id}`, { state: "skipped", reason: asked.reasons.join(",") }));

  const counts = await readCounts(db, id);
  const standing = await standingOf(db, c, counts);
  const manage = canManage(user);
  const base = `/campaigns/${id}`;
  const state = textParam(query.state);
  const reason = textParam(query.reason);
  const q = textParam(query.q)?.trim() || undefined;
  const cursor = textParam(query.cursor) ?? null;
  const before = textParam(query.before) ?? null;
  const at = Math.max(0, Number(textParam(query.at) ?? 0) || 0);
  const states = state?.split(",").filter((s): s is RecipientState => (RECIPIENT_STATES as string[]).includes(s)) ?? [];
  const reasons = reason?.split(",").filter((s): s is SkipReason => (SKIP_REASONS as string[]).includes(s)) ?? [];
  const outcomeRaw = textParam(query.outcome);
  const outcome = (RECIPIENT_OUTCOMES as readonly string[]).includes(outcomeRaw ?? "") ? (outcomeRaw as RecipientOutcome) : null;
  const recipients = await listRecipients(db, id, { states, reasons, outcome, q, cursor, before });
  const own = { state: state || undefined, reason: reason || undefined, outcome: outcome ?? undefined, q };
  const results = await campaignResults(db, c);
  const booked = results ? await meetingsBooked(db, { campaignId: c.id }) : 0;
  const carried = c.frozen ? await sentThrough(db, id) : [];
  const moved = c.frozen ? await failovers(db, id) : [];
  const serviceKinds = carried.length > 1 || moved.length ? new Map((await db.select({ name: mailServices.name, kind: mailServices.kind }).from(mailServices)).map((m) => [m.name, m.kind as string])) : new Map<string, string>();
  const markOf = (name: string) => {
    const kind = serviceKinds.get(name);
    return kind && hasServiceMark(kind) ? <ServiceMark service={kind} size={14} /> : null;
  };
  const through =
    carried.length > 1 ? (
      <span className="growth-through">
        {carried.map((t) => (
          <span key={t.serviceId ?? t.name}>
            {markOf(t.name) ?? <Icon name="server" size={14} />}
            {figure(t.count)} through {t.name}
          </span>
        ))}
      </span>
    ) : null;
  const test = c.frozen?.subjectTest ?? null;

  const frozen = c.frozen;
  // Not started yet (scheduled, or cancelled before its time): the audience as it stands now.
  const live = frozen ? null : await audienceSplit(db, c);
  const groups = SPLIT_GROUPS.map((g) => ({
    ...g,
    // Once it has gone, the lead row counts everyone it was addressed to (the story above counts what went): "On the
    // list", so 129 here never reads against 128 sent there.
    label: g.key === "receive" ? (c.state === "sent" ? "On the list" : receiveLabel(c.state, Boolean(frozen))) : g.label,
    n: live ? ("error" in live ? 0 : live.groups[g.key]) : g.key === "receive" ? standing.toSend : g.reasons.reduce((sum, r) => sum + (counts.skippedBy[r] ?? 0), 0),
  }));
  const design = frozen?.document ?? c.document;
  const ctx = frozen
    ? { companyAccent: frozen.company.accent, company: { name: frozen.company.name, address: frozen.company.address, logoUrl: frozen.company.logoUrl } }
    : await designContext(db).then((d) => ({ companyAccent: d.companyAccent, company: d.company }));
  const shown = renderEmail(
    design,
    {
      ...ctx,
      baseUrl: env().BASE_URL,
      unsubscribeUrl: previewUnsubscribeUrl(),
      values: mergeValuesOf({ id: user.id, email: user.email, firstName: user.name.split(/\s+/)[0] ?? null, lastName: user.name.split(/\s+/).slice(1).join(" ") || null, company: null, attributes: {} }),
      subject: frozen?.subject ?? c.subject,
    },
    { lint: false },
  ).html;
  const selfPaused = c.state === "paused" && (c.pauseReason === "bounces" || c.pauseReason === "complaints");
  // An agent's ask, waiting for a person: what would stop it going now, and who it would reach.
  const waitingCheck = c.state === "waiting" ? await checkCampaign(db, c, user) : null;
  const waitingBlocked = waitingCheck ? blockedSentence(waitingCheck) : null;
  // Who the frequency cap would hold back at its time, so the count below is not read as who gets it.
  const scheduledCheck = c.state === "scheduled" ? await checkCampaign(db, c, user) : null;
  const scheduledCapped =
    scheduledCheck?.audience && scheduledCheck.reach?.heldBack.capped && scheduledCheck.frequencyCap
      ? cappedWords(scheduledCheck.reach, scheduledCheck.audience.receive, scheduledCheck.frequencyCap, scheduledCheck.reach.at.getTime() > Date.now())
      : null;
  const slow = waitingCheck?.spread ? spreadWords(waitingCheck.spread) : null;
  const tested = c.state === "waiting" && live && !("error" in live) ? testSentence(c.subjectTest, reachWords(waitingCheck?.reach ?? null, live.receive).count) : null;
  const archived = c.state === "waiting" ? await archiveLine(db, c) : null;
  const spoken = c.state === "waiting" ? languagesLine(await sendLanguages(db, c), (await languagesNow(db)).default) : null;
  const reached = live && !("error" in live) ? reachWords(waitingCheck?.reach ?? null, live.receive) : null;
  const waitingSummary = live && !("error" in live) ? `${reached!.who} will receive it: ${audienceWords(c)}.${reached!.rest}${tested ? ` ${tested}` : ""}${archived ? ` ${archived}` : ""}${spoken ? ` ${spoken}` : ""}${slow ? ` ${slow}` : ""}` : live && "error" in live ? live.error : "";
  // What this page shows, carried by its Release and Pick forms: they are refused if it has changed since.
  const seen = await campaignFingerprint(db, c);
  // Released while the link to Fennec is on, and waiting for Fennec to answer before it goes
  // (lib/fennec/gate.ts).
  const fennecWait = c.state === "scheduled" && c.fennecWaitSince !== null;
  const story = Boolean(frozen && results && standing.sent > 0);
  const paper = c.state !== "waiting" && !story;
  const went = frozen?.sendHours && c.startedAt ? await whenItWent(db, c.id, new Date(frozen.at), frozen.sendHours.windowHours) : null;
  const postAbout = c.state === "sent" && (await aiReady("best"));
  // When each went is a column only while it is going: once it has gone, every row says the same few minutes.
  const sentColumn = c.state === "sending" || c.state === "paused";
  const doing = Boolean(results?.tracked || test);
  const columns = 3 + (doing ? 1 : 0) + (sentColumn ? 1 : 0);
  const reachSaid = c.state === "waiting";

  return (
    <>
      <AutoRefresh everyMs={4000} active={c.state === "sending" || fennecWait} />
      <PageHead
        composition="record"
        className="growth-campaign-head"
        title={c.name}
        state={<CampaignMark campaign={c} decide={manage} />}
        actions={
          <div className="growth-actions">
          {postAbout ? (
            <NextLink className={buttonClass({ variant: "ghost" })} href={`/posts/new?from=${encodeURIComponent(`growth:campaign/${id}`)}`}>
              <Icon name="megaphone" />
              Write a post about it
            </NextLink>
          ) : null}
          <CampaignControls
            id={id}
            name={c.name}
            state={c.state}
            manage={manage}
            pause={pauseCampaignAction}
            resume={resumeCampaignAction}
            cancel={cancelCampaignAction}
            unschedule={unscheduleCampaignAction}
            duplicate={duplicateCampaignAction}
            saveAsTemplate={saveCampaignAsTemplateAction}
          />
          </div>
        }
      >
        {(c.state === "sent" || c.state === "waiting") && pictureOf(design) ? (
          <span className="growth-record-face">
            <EmailThumb plain document={design} subject={frozen?.subject ?? c.subject} companyAccent={ctx.companyAccent} />
          </span>
        ) : null}
      </PageHead>
      <div className="growth-body">
        {c.state === "waiting" ? (
          <div className="growth-campaign-decide">
            {/* The release card first, so a phone reads it before the email; beside the email on a wide screen. */}
            <WaitingDecision
              askedBy={c.askedByName}
              askedAt={c.askedAt?.toISOString() ?? null}
              askedFor={c.askedFor?.toISOString() ?? null}
              note={c.askNote}
              summary={waitingSummary}
              blocked={waitingBlocked}
              manage={manage}
              release={releaseWaitingInPlaceAction.bind(null, id, seen)}
              sendBack={sendBackInPlaceAction.bind(null, id)}
            />
            <EmailOnPaper html={shown} title={`${c.name}, as a reader will get it`} scale={0.92} label="What would go" />
          </div>
        ) : null}
        {c.journeyId ? null : <ArchiveAsk db={db} campaign={c} user={user} />}
        {fennecWait ? (
          <Alert tone="warning" title="Waiting for Fennec">
            {c.fennecWaitReason} It has waited since <LocalTime at={c.fennecWaitSince!.toISOString()} />. Nothing has been sent.
          </Alert>
        ) : null}
        {scheduledCapped ? <Alert tone="warning">{scheduledCapped}</Alert> : null}
        {c.state === "sending" ? (
          <section className="growth-campaign-going" aria-label="Sending">
              <div className="growth-stack">
                {standing.toSend > 0 ? <Progress label={standing.progress} value={standing.sent} max={standing.toSend} showValue={false} /> : null}
                {standing.waiting ? (
                  <p>
                    {standing.waitingAt ? (
                      <>
                        {standing.waitingAt.before}
                        <LocalTime at={standing.waitingAt.at} format="datetime" />
                        {standing.waitingAt.after}
                      </>
                    ) : (
                      standing.waiting
                    )}
                    {manage && standing.limitSettings ? (
                      <>
                        {" "}
                        <Link asChild>
                          <NextLink href={standing.limitSettings}>{standing.limitLabel}</NextLink>
                        </Link>
                      </>
                    ) : null}
                  </p>
                ) : (
                  <p className="growth-muted">Sending now.</p>
                )}
              </div>
          </section>
        ) : c.state === "paused" ? (
          <Alert
            tone="warning"
            title={selfPaused ? "It paused itself" : c.pauseReason === "blocked" ? "It could not start" : "Paused"}
            action={
              selfPaused ? (
                <Link asChild>
                  <NextLink href={hrefWith(base, { state: c.pauseReason === "bounces" ? "bounced" : "complained" })}>{c.pauseReason === "bounces" ? "See who bounced" : "See who marked it as spam"}</NextLink>
                </Link>
              ) : undefined
            }
          >
            {standing.paused}{" "}
            {c.frozen ? `${standing.progress} before it stopped${selfPaused ? `; ${figure(c.pauseReason === "bounces" ? counts.hardBounces : counts.complained)} of them ${c.pauseReason === "bounces" ? "bounced hard" : "were marked as spam"}` : ""}. ` : ""}
            {manage ? "Nothing more goes until it is resumed." : `A person who can manage ${HEAD.place} can resume it.`}
          </Alert>
        ) : c.state === "scheduled" && c.scheduledAt && !fennecWait ? (
          new Date(c.scheduledAt).getTime() - Date.now() < 24 * 60 * 60 * 1000 ? (
            <div className="growth-campaign-scheduled">
              <NextOutCard title={c.name} at={c.scheduledAt} now={new Date()} label="Scheduled" image={pictureOf(design) ? { src: pictureOf(design)!, alt: "" } : undefined} meta={<LocalTime at={c.scheduledAt} format="datetime" />} />
              <p>It is checked again then, and if anything it needs is missing it waits and the people who can manage {HEAD.place} are told.</p>
            </div>
          ) : (
            <p className="growth-campaign-when">
              <Icon name="clock" />
              <span>
                It goes <b><LocalTime at={c.scheduledAt} format="datetime" /></b> (<LocalTime at={c.scheduledAt} format="relative" />). It is checked again then, and if anything it needs is missing it waits and the people who can manage {HEAD.place} are told.
              </span>
            </p>
          )
        ) : c.state === "cancelled" ? (
          <Banner tone="info" title="Cancelled">
            {standing.sent ? `${standing.progress} before it was cancelled; that mail cannot be called back. ` : "Nothing was sent. "}
            {counts.skippedBy.cancelled ? `${figure(counts.skippedBy.cancelled)} still waiting were not sent.` : ""}
          </Banner>
        ) : null}

        {story && results ? <CampaignResults campaign={c} results={results} counts={counts} standing={standing} base={base} emailHtml={shown} /> : null}
        {booked > 0 ? <p className="growth-muted">{BOOKING_WORDS.bookedLine(booked, "this email's booking link")}</p> : null}
        {went ? <WhenItWent went={went} /> : null}
        {frozen?.tracking?.opens === false ? <p className="growth-muted">{COUNT_OPENS_COPY.notCounted}</p> : null}

        {results?.variants && test ? (
          <section className="growth-emails-sec" aria-label={test.what ? "Versions" : "Two subjects"}>
            <SectionHead title={test.what ? "Versions" : "Two subjects"} aside={`Each went first to its own test group; ${testWords(c, people)}`} />
              <div className="growth-stack">
                <Table caption={`The ${test.what ? "versions'" : "two subjects'"} test groups, compared by the people who clicked, not counting clicks in the first minute (likely a mail scanner)`} stack embedded>
                  <THead>
                    <Tr>
                      <Th>{test.what && test.what !== "subject" ? "Version" : "Subject"}</Th>
                      <Th width={110} numeric>
                        Sent
                      </Th>
                      <Th width={130} numeric>
                        Clicked
                      </Th>
                      <Th width={150} numeric>
                        {OPENED_AT_LEAST}
                      </Th>
                      <Th width={130} numeric>
                        Unsubscribed
                      </Th>
                    </Tr>
                  </THead>
                  <TBody>
                    {results.variants.map((v) => (
                      <Tr key={v.variant}>
                        <Td>
                          <IdentCell
                            title={v.label}
                            titleText={v.label}
                            sub={`${test.what ? "Version" : "Subject"} ${v.variant.toUpperCase()}${v.variant === "a" ? ", the email's own" : ""}`}
                            flags={c.testWinner === v.variant ? <Chip size="sm" tone="success">Went to the rest</Chip> : undefined}
                          />
                        </Td>
                        <Td label="Sent" numeric>
                          {figure(v.outcomes.sent)}
                        </Td>
                        <Td label="Clicked" numeric>
                          {figure(v.outcomes.clicked.byPerson)}{" "}
                          {v.outcomes.delivered.n > 0 ? <span className="growth-muted">({percent(v.outcomes.clicked.byPerson / v.outcomes.delivered.n)})</span> : null}
                        </Td>
                        <Td label={OPENED_AT_LEAST} numeric>
                          {figure(v.outcomes.opened.n)} {percent(v.outcomes.opened.share) ? <span className="growth-muted">({percent(v.outcomes.opened.share)})</span> : null}
                        </Td>
                        <Td label="Unsubscribed" numeric>
                          {figure(v.outcomes.unsubscribed.n)}
                        </Td>
                      </Tr>
                    ))}
                  </TBody>
                </Table>
                {/* The words change when the lead could be chance; the pick does not. */}
                {results.chance ? (
                  <Insight variant="inline" provenance={<span className="growth-muted">From the test groups' clicks, by a 95% interval of the difference.</span>}>
                    {results.chance}
                  </Insight>
                ) : null}
                {manage && c.testPhase === "waiting" && (c.state === "sending" || c.state === "paused") ? (
                  <PickWinner
                    rest={people(Math.max(0, standing.toSend - results.variants.reduce((n, v) => n + v.outcomes.sent, 0)))}
                    noun={test.what ? "version" : "subject"}
                    versions={Object.fromEntries(results.variants.map((v) => [v.variant, v.label]))}
                    pick={pickWinnerAction.bind(null, id, seen)}
                  />
                ) : null}
              </div>
          </section>
        ) : null}
        <div className={paper ? "growth-campaign-grid" : undefined}>
          <div className="growth-stack">
            <div className="growth-columns">
              {story ? null : (
              <section className="growth-emails-sec" aria-label={splitTitle(c.state, Boolean(frozen))}>
                  <SectionHead title={splitTitle(c.state, Boolean(frozen))} aside={reachSaid ? undefined : audienceWords(c)} />
                    {live && "error" in live ? (
                      <p className="growth-muted">{live.error}</p>
                    ) : (
                      <AudienceSplitView
                        lead={!reachSaid}
                        groups={groups.map((g) => ({
                          key: g.key,
                          label: g.label,
                          n: g.n,
                          link: frozen
                            ? (n: string) => (
                                <Link asChild>
                                  <NextLink href={g.key === "receive" ? hrefWith(base, { state: "queued,sending,sent,delivered,bounced,complained,failed" }) : hrefWith(base, { state: "skipped", reason: g.reasons.join(",") })}>{n}</NextLink>
                                </Link>
                              )
                            : undefined,
                        }))}
                      />
                    )}
                </section>
              )}
              <FeedbackCampaignCard campaignId={c.id} />
              <section className="growth-emails-sec growth-campaign-facts" aria-label="About this email">
                <SectionHead title="About this email" />
                  <Facts
                    items={[
                      { label: "From", value: frozen ? `${frozen.sender.name}, ${frozen.sender.email}` : c.senderName ? `${c.senderName}, ${c.senderEmail}` : null },
                      ...(story || reachSaid ? [{ label: "Topic", value: c.topicName }] : []),
                      { label: "Preview line", value: design.settings.preheader || "None" },
                      ...(test ? [{ label: "Second subject", value: test.subject }] : []),
                      ...(frozen && !frozen.tracking ? [{ label: "Opens and clicks", value: "Not tracked: tracking was off when it went" }] : []),
                      ...(through ? [{ label: "Sent through", value: through }] : []),
                      ...(frozen?.spam ? [{ label: "Spam check when it went", value: `${BAND_WORDS[frozen.spam.band].label}${frozen.spam.version ? `, for version ${frozen.spam.version.toUpperCase()}, the highest of the test` : ""}` }] : []),
                      ...moved.map((f, i) => ({
                        label: i === 0 ? "Taken over" : "Taken over again",
                        value: (
                          <>
                            At <LocalTime at={f.at.toISOString()} format="time" /> {f.rested}; {markOf(f.fallback)}
                            {f.fallback} carried {figure(f.carried)}
                            {f.until ? (
                              <>
                                {" "}
                                until <LocalTime at={f.until.toISOString()} format="time" />
                              </>
                            ) : null}
                            .
                          </>
                        ),
                      })),
                      ...(c.state === "waiting" || (c.approvedByName && c.approvedByName === c.releasedByName) ? [] : [{ label: c.state === "scheduled" ? "Scheduled by" : "Released by", value: `${c.releasedByName ?? "Someone no longer here"}${c.releasedByAgent ? " (an agent)" : ""}` }]),
                      ...(c.approvedByName ? [{ label: "Asked by an agent, released by", value: c.approvedByName }] : []),
                      // A time that has not come is left out, not said as "Not yet".
                      ...(c.startedAt ? [{ label: "Started", value: <LocalTime at={c.startedAt} format="datetime" /> }] : []),
                      ...(c.finishedAt ? [{ label: c.state === "cancelled" ? "Cancelled" : "Finished", value: <LocalTime at={c.finishedAt} format="datetime" /> }] : []),
                      ...(c.preparedByAgent ? [{ label: "Prepared", value: "By an agent" }] : []),
                      ...(c.journeyId ? [] : [{ label: "Public archive", value: <ArchiveFact db={db} campaign={c} user={user} /> }]),
                    ]}
                  />
              </section>
            </div>
          </div>
          {paper ? <EmailOnPaper html={shown} title={`${c.name}, as a reader ${frozen ? "got" : "will get"} it`} label={frozen ? "What was sent" : "What will be sent"} /> : null}
        </div>

        {c.frozen && (standing.counts.total > 0 || states.length || reasons.length || outcome || q) ? (
          <Table
            caption="Recipients"
            stack="line"
            layout="fixed"
            className="growth-commas growth-recipients-table"
            toolbar={
              <ToolbarBand label="Find recipients">
                <ListFilters
                  search={{ q: q ?? "", label: "Search recipients", placeholder: "Search address or name" }}
                  facets={[
                    { name: "state", label: "State", multiple: true, options: RECIPIENT_STATES.map((s) => ({ value: s, label: RECIPIENT_STATE_COPY[s].label })) },
                    { name: "reason", label: "Why not sent", multiple: true, options: SKIP_REASONS.filter((r) => r !== "basis").map((r) => ({ value: r, label: SKIP_COPY[r] })) },
                    // Without tracking there were no clicks or opens to filter by; an unsubscribe is known either way.
                    { name: "outcome", label: "What they did", options: RECIPIENT_OUTCOMES.filter((k) => results?.tracked || k === "unsubscribed" || k === "capped").map((k) => ({ value: k, label: OUTCOME_COPY[k].label })) },
                  ]}
                  values={{ state: state ?? "", reason: reason ?? "", outcome: outcome ?? "" }}
                  matching={count(recipients.total, "recipient", "recipients")}
                  actions={
                    <OutcomeActions
                      outcomeLabel={outcome ? OUTCOME_COPY[outcome].label : null}
                      makeSegment={outcome ? segmentOfOutcomeAction.bind(null, id, outcome) : null}
                      exportHref={manage ? `/api/campaigns/${id}/export` : null}
                    />
                  }
                />
              </ToolbarBand>
            }
            footer={
              recipients.next || recipients.prev ? (
                <Pagination
                  from={recipients.rows.length ? at + 1 : 0}
                  to={at + recipients.rows.length}
                  total={recipients.total}
                  prevHref={recipients.prev ? hrefWith(base, { ...own, before: recipients.prev, at: Math.max(0, at - RECIPIENT_PAGE) || undefined }) : null}
                  nextHref={recipients.next ? hrefWith(base, { ...own, cursor: recipients.next, at: at + recipients.rows.length }) : null}
                />
              ) : undefined
            }
          >
            <THead>
              <Tr>
                <Th>Recipient</Th>
                {/* The name column takes what is left, so "No permission on record" keeps one line at 1024. */}
                <Th width={112}>State</Th>
                <Th width={210}>Detail</Th>
                {doing ? <Th width={190}>What they did</Th> : null}
                {sentColumn ? <Th width={150}>Sent</Th> : null}
              </Tr>
            </THead>
            <TBody>
              {recipients.rows.length === 0 ? (
                <TableEmpty
                  columns={columns}
                  filtered={standing.counts.total > 0}
                  title={standing.counts.total ? (outcome ? `Nobody yet: ${OUTCOME_COPY[outcome].label.toLowerCase()}` : "No recipients match") : "Reading the audience"}
                  hint={standing.counts.total ? "Clear the filter or the search to see them all." : "The recipients appear here as the audience is read."}
                />
              ) : (
                recipients.rows.map((r) => (
                  <Tr key={r.contactId}>
                    <Td>
                      <IdentCell
                        title={
                          r.email ? (
                            <Link asChild>
                              <NextLink href={`/contacts/${r.contactId}`}>{r.name ?? r.email}</NextLink>
                            </Link>
                          ) : (
                            <span className="growth-muted">Erased contact</span>
                          )
                        }
                        titleText={r.name ?? (r.email || "Erased contact")}
                        sub={r.name ? r.email : undefined}
                      />
                    </Td>
                    <Td label="State">
                      <Chip size="sm" tone={RECIPIENT_STATE_COPY[r.state].tone}>
                        {RECIPIENT_STATE_COPY[r.state].label}
                      </Chip>
                    </Td>
                    {/* An empty cell holds nothing at all, so a phone's line draws no label without a value. */}
                    <Td label="Detail">{detailOf(r) ? <span className="growth-muted growth-detail" title={detailOf(r)}>{detailOf(r)}</span> : null}</Td>
                    {doing ? (
                      <Td label="What they did">
                        {r.variant || r.clicks > 0 || r.opens > 0 || r.unsubscribedAt || r.archived ? (
                          <span className="growth-chips">
                            {r.variant ? <Chip size="sm" tone="neutral">{`Subject ${r.variant.toUpperCase()}`}</Chip> : null}
                            {r.clicks > 0 ? (
                              <Chip size="sm" tone={r.clicks > r.autoClicks ? "accent" : "quiet"}>
                                {r.clicks > r.autoClicks ? count(r.clicks, "click", "clicks").replace(/^1 click$/, "Clicked once").replace(/^(\d[\d,]*) clicks$/, "Clicked $1 times") : "Early clicks only"}
                              </Chip>
                            ) : null}
                            {r.opens > 0 ? <Chip size="sm" tone="info">{OPENED_AT_LEAST}</Chip> : null}
                            {r.unsubscribedAt ? <Chip size="sm" tone="warning">Unsubscribed</Chip> : null}
                            {r.archived ? <Chip size="sm" tone="quiet">Archived</Chip> : null}
                          </span>
                        ) : null}
                      </Td>
                    ) : null}
                    {sentColumn ? <Td label="Sent">{r.sentAt ? <LocalTime at={r.sentAt} format="relative" /> : null}</Td> : null}
                  </Tr>
                ))
              )}
            </TBody>
          </Table>
        ) : null}
      </div>
    </>
  );
}

function detailOf(r: { skipReason: SkipReason | null; suppression: string | null; state: RecipientState; bounce: string | null; failure: string | null }): string {
  if (r.skipReason) return SKIP_COPY[r.skipReason] + (r.suppression ? ` (${r.suppression})` : "");
  if (r.state === "bounced") return `${r.bounce === "hard" ? "Address does not take mail" : "Held up for now"}${r.failure ? `: ${r.failure}` : ""}`;
  return r.failure ?? "";
}


function testWords(c: { testPhase: string | null; testWinner: string | null; testDecision: string | null; frozen: { subjectTest?: { pick: string; what?: string } | null } | null; pausedByName: string | null }, _people: (n: number) => string): string {
  if (c.testPhase === "testing" || !c.testPhase) return "the better one goes to the rest once every test group has had it.";
  if (c.testPhase === "waiting") return c.frozen?.subjectTest?.pick === "manual" ? `the rest wait for a person who can manage ${HEAD.place} to pick.` : "the rest get the one more people clicked when the wait ends.";
  const which = `${c.frozen?.subjectTest && "what" in c.frozen.subjectTest && c.frozen.subjectTest.what ? "version" : "subject"} ${String(c.testWinner).toUpperCase()}`;
  switch (c.testDecision) {
    case "clicks":
      return `${which} went to the rest: more people clicked it.`;
    case "tie":
      return `${which} went to the rest: the leaders were level, so the earliest of them.`;
    case "no_clicks":
      return `${which} went to the rest: nobody clicked in any group, so the email's own.`;
    case "person":
      return `${which} went to the rest: a person picked it.`;
    default:
      return `${which} went to the rest.`;
  }
}

function pictureOf(doc: { blocks: ReadonlyArray<{ type: string; src?: string }> }): string | null {
  for (const b of doc.blocks) if (b.type === "image" && b.src) return b.src;
  return null;
}
