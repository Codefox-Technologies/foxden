import { seesTeam } from "@/modules/auth/sees-team";
import Link from "next/link";
import { notFound } from "next/navigation";
import { asc, eq } from "drizzle-orm";
import { getLocale, getTranslations } from "next-intl/server";
import { ArrowLeft, ArrowUpRight, BriefcaseBusiness, Fingerprint, Gauge, ShieldCheck, Timer, TrendingUp } from "lucide-react";
import { db } from "@/db/client";
import { acquisitionCampaignRevisions, companies, contacts, users } from "@/db/schema";
import { requireUser } from "@/lib/session";
import { getProspectDetail } from "@/modules/acquisition/repository";
import { signalContributionLabel } from "@/modules/acquisition/sectors";
import { offeredOptions, optionList } from "@/modules/settings/option-lists";
import { EditOptionList } from "@/components/edit-option-list";
import { Badge, Field, Select, Textarea, type BadgeTone, formatDateTime } from "@/components/ui";
import { FluidBarList } from "@brand/react/FluidCharts";
import { scoreView } from "./score-view";
import { EmptyState } from "@brand/react/feedback";
import { Person } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { CompanyMark } from "@/components/company-mark";
import { ModalFooter, ModalRecord } from "@/components/modal";
import { Popup } from "@/components/popup";
import { OwnerPicker } from "@/components/record/owner-picker";
import { CardHead, Fact, Facts, MetricStrip, RecordCard, RecordColumns, RecordHeader, Unset, type Metric } from "@/components/record/parts";
import styles from "@/components/record/record.module.css";
import { acceptProspectAction, assignProspectAction, convertProspectAction, dismissProspectAction } from "../actions";
import { ProspectStatusBadge } from "../status-badge";
import { HeadBand } from "@brand/react/Frame";

export const dynamic = "force-dynamic";
export const metadata = { title: "Prospect" };

/** The three gate columns share one vocabulary of verdicts, so they share one ladder. */
const GATE_TONE: Record<string, BadgeTone> = {
  eligible: "good",
  passed: "good",
  current: "good",
  unknown: "warning",
  review: "warning",
  aging: "warning",
  ineligible: "serious",
  blocked: "serious",
  stale: "serious",
};

export default async function ProspectDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const [detail, t, tc, locale, userRows, companyRows, reasons] = await Promise.all([
    getProspectDetail(db, id),
    getTranslations("acquisition"),
    getTranslations("common"),
    getLocale(),
    db.select().from(users).orderBy(asc(users.name)),
    db.select().from(companies).orderBy(asc(companies.name)).limit(300),
    // Why a prospect is dismissed is a list an admin edits beside the picker (PART-18).
    optionList(db, "acquisition_disposition"),
  ]);
  if (!detail) notFound();
  // Read scoping mirrors the mutation guard (assertProspectAccess): a member
  // may only see prospects they own. notFound() (not redirect) avoids leaking
  // that the prospect exists.
  if (!seesTeam(user) && detail.match.ownerId !== user.id) notFound();
  const companyId = detail.match.acceptedCompanyId ?? detail.prospect.companyId;
  const companyContacts = companyId
    ? await db.select().from(contacts).where(eq(contacts.companyId, companyId)).orderBy(asc(contacts.firstName))
    : [];
  const terminal = ["dismissed", "converted", "archived"].includes(detail.match.status);

  const { match } = detail;
  // The five components do not share a ceiling: each is its own campaign weight
  // times a 0–1 ratio, 30/25/20/15/10 by default. Drawn raw against each other
  // a maxed-out Identity (10 of 10) is a third the bar of a maxed-out Fit (30
  // of 30), so the heaviest component always led the ranking however badly the
  // prospect scored on it — on the card the module advertises as its
  // explainability. Each bar is the share of its OWN weight earned, against a
  // fixed 0–100 scale; the points and the ceiling stay in the label, so the
  // "these five add up to the score" reading is not lost.
  const weights = detail.campaign.scoreWeights;
  const scoreRow = (label: string, points: number, weight: number) => ({
    label,
    // A weight of nought is legal — only the five have to total 100 — so a
    // component that can earn nothing draws empty rather than NaN.
    value: weight > 0 ? Math.round((points / weight) * 100) : 0,
    valueLabel: `${points}/${weight}`,
  });
  const scoreRows = [
    scoreRow(t("score.fit"), match.campaignFitScore, weights.campaignFit),
    scoreRow(t("score.pain"), match.automationPainScore, weights.automationPain),
    scoreRow(t("score.intensity"), match.hiringIntensityScore, weights.hiringIntensity),
    scoreRow(t("score.recency"), match.recencyScore, weights.recency),
    scoreRow(t("score.identity"), match.identityQualityScore, weights.identityQuality),
  ];
  // A V2 prospect's score is its pack contributions; the five V1 bars are all nought for it (score-view.ts).
  const view = scoreView(match, detail.scoreEvaluation);
  const scoreHead = (
    <span className="text-sm">
      <span className="font-semibold tabular-nums">{match.score}</span>
      <span className="text-muted-foreground">/100</span>
    </span>
  );
  const gate = (value: string) => <Badge tone={GATE_TONE[value] ?? "neutral"}>{t(`gateStatus.${value}`)}</Badge>;

  // The pack/concept pairs are stored as loose JSON, so they are read as
  // numbers here rather than trusted as such — and folded, because two rows
  // sharing a label would collide as list keys.
  // Named by the packs of the revision that scored it: the campaign's own (PART-01).
  const scoredBy = detail.scoreEvaluation
    ? (await db.select({ packs: acquisitionCampaignRevisions.signalPacks }).from(acquisitionCampaignRevisions).where(eq(acquisitionCampaignRevisions.id, detail.scoreEvaluation.campaignRevisionId)))[0]?.packs
    : undefined;
  const packs = (scoredBy ?? []).filter((pack) => typeof pack === "object");
  const contributions = new Map<string, number>();
  for (const item of detail.scoreEvaluation?.contributions ?? []) {
    const label = signalContributionLabel(packs, String(item.packKey), String(item.conceptKey));
    const points = Number(item.points);
    if (!Number.isFinite(points)) continue;
    contributions.set(label, (contributions.get(label) ?? 0) + points);
  }

  // The prospect in five numbers, as every record page opens (Dorian): the
  // score and the priority the gauge drew, then the three gates.
  const metrics: Metric[] = [
    {
      key: "score",
      icon: Gauge,
      label: t("table.score"),
      value: <>{match.score}<span className="text-sm font-normal text-muted-foreground">/100</span></>,
      // The policy version was a stat tile of its own, which made metadata
      // read as one of the five numbers that describe the prospect.
      hint: t("policyVersion", { version: match.scorePolicyVersion }),
      href: "#score",
    },
    { key: "priority", icon: TrendingUp, label: t("commercialPriority"), value: `${match.commercialPriority}%`, hint: null },
    { key: "eligibility", icon: ShieldCheck, label: t("gates.eligibility"), value: gate(match.eligibilityStatus), hint: null, text: true },
    { key: "identity", icon: Fingerprint, label: t("gates.identity"), value: gate(match.identityGateStatus), hint: null, text: true },
    { key: "freshness", icon: Timer, label: t("gates.freshness"), value: gate(match.freshnessStatus), hint: null, text: true },
  ];

  // Every owner picker in the app drops disabled accounts; this one offered
  // ex-employees, and a prospect assigned to one stalls silently. Whoever owns
  // it now stays selectable, or the menu would not show its own owner.
  const people = userRows.filter((owner) => (!owner.disabledAt && owner.kind === "person") || owner.id === match.ownerId);
  const owner = match.ownerId ? userRows.find((u) => u.id === match.ownerId) ?? null : null;
  const canDecide = !terminal && !detail.campaign.dryRun && match.status !== "accepted";
  // What accepting makes, as the campaign says (PART-16).
  const asLead = detail.campaign.acceptAs === "lead";
  const convertLabel = t(asLead ? "convertLead" : "convert");

  const face = <CompanyMark name={detail.prospect.displayName} size="md" />;
  return (
    <ModalRecord face={face} name={detail.prospect.displayName}>
    <div className="mx-auto w-full max-w-[1360px] space-y-6">
      <HeadBand composition="record">
        <Link href="/acquisition" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-accent-700">
          <ArrowLeft size={14} aria-hidden />
          {t("breadcrumb")}
        </Link>

        <RecordHeader
          kind="prospect"
          face={face}
          title={detail.prospect.displayName}
          badges={<ProspectStatusBadge status={match.status} label={t(`statuses.${match.status}`)} />}
          subtitle={
            <>
              <Link href={`/acquisition?campaign=${detail.campaign.id}`} className="hover:text-accent-700">{detail.campaign.name}</Link>
              <span aria-hidden>·</span>
              <span>{detail.prospect.primaryLocation ?? "—"}</span>
            </>
          }
          // Each decision opens its form in a dialog (Corwin), so the page
          // stays still instead of growing a form in place.
          actions={
            canDecide || match.status === "accepted" ? (
              <>
                {canDecide ? (
                  <>
                    <Popup variant="primary" size="default" label={t("accept")} title={t("accept")}>
                      <form action={acceptProspectAction} className="space-y-4">
                        <input type="hidden" name="campaignProspectId" value={id} />
                        <Field label={t("existingCompanyOptional")}>
                          <Select name="selectedCompanyId" defaultValue="">
                            <option value="">{t("createOrMatch")}</option>
                            {companyRows.map((company) => <option key={company.id} value={company.id}>{company.name}</option>)}
                          </Select>
                        </Field>
                        <input type="hidden" name="ownerId" value={match.ownerId ?? ""} />
                        {match.status === "rejected" ? (
                          <Field label={t("overrideReason")}>
                            <Textarea required name="rejectionOverrideReason" rows={2} placeholder={t("overrideReasonPlaceholder")} />
                          </Field>
                        ) : null}
                        <ModalFooter label={t("accept")} />
                      </form>
                    </Popup>
                    {/* The reasons are the instance's list, as the server checks them (PART-18). */}
                    <Popup size="default" label={t("dismiss")} title={t("dismiss")}>
                      <form action={dismissProspectAction} className="space-y-4">
                        <input type="hidden" name="campaignProspectId" value={id} />
                        <Field label={t("dismissReason")}>
                          <Select required name="category" defaultValue="">
                            <option value="" disabled>{t("selectReason")}</option>
                            {offeredOptions(reasons).map((reason) => <option key={reason.value} value={reason.value}>{reason.label}</option>)}
                          </Select>
                        </Field>
                        <Field label={t("dismissNotes")}>
                          <Textarea name="reason" rows={2} placeholder={t("dismissNotesPlaceholder")} />
                        </Field>
                        <ModalFooter label={t("dismiss")} tone="danger" />
                      </form>
                      {/* Outside the form: the list editor has forms of its own. */}
                      {user.role === "admin" ? <div className="mt-3 flex justify-end"><EditOptionList list="acquisition_disposition" title={t("dismissReasons")} items={reasons} /></div> : null}
                    </Popup>
                  </>
                ) : null}
                {match.status === "accepted" ? (
                  <Popup variant="primary" size="default" label={convertLabel} title={convertLabel}>
                    <form action={convertProspectAction} className="space-y-4">
                      <input type="hidden" name="campaignProspectId" value={id} />
                      <Field label={t("contact")}>
                        <Select required name="contactId" defaultValue="">
                          <option value="">{t("selectContact")}</option>
                          {companyContacts.map((contact) => <option key={contact.id} value={contact.id}>{contact.firstName} {contact.lastName}</option>)}
                        </Select>
                      </Field>
                      {companyContacts.length === 0 ? (
                        <p className="rounded-lg border border-border border-l-2 border-l-[var(--fx-warn)] px-3 py-2 text-sm">{t(asLead ? "contactRequiredLead" : "contactRequired")}</p>
                      ) : null}
                      <ModalFooter label={convertLabel} disabled={companyContacts.length === 0} />
                    </form>
                  </Popup>
                ) : null}
              </>
            ) : undefined
          }
          facts={
            user.role === "admin" ? (
              <OwnerPicker
                assign={assignProspectAction.bind(null, id)}
                owner={owner ? { id: owner.id, name: owner.name } : null}
                people={people}
                label={t("owner")}
                unassigned={tc("unassigned")}
              />
            ) : owner ? (
              <Person name={owner.name} hue={personHue(owner.id)} person={owner.id} size="xs" />
            ) : (
              <span>{tc("unassigned")}</span>
            )
          }
          chips={
            companyId || match.convertedDealId || match.convertedLeadId ? (
              <>
                {companyId ? (
                  <Link href={`/companies/${companyId}`} className={`${styles.chip} pr-2.5 hover:border-[var(--fx-accent)]`}>
                    {t("viewCompany")}
                    <ArrowUpRight size={14} aria-hidden className="text-[var(--fx-accent-ink)]" />
                  </Link>
                ) : null}
                {match.convertedDealId ? (
                  <Link href={`/deals/${match.convertedDealId}`} className={`${styles.chip} pr-2.5 hover:border-[var(--fx-accent)]`}>
                    {t("viewDeal")}
                    <ArrowUpRight size={14} aria-hidden className="text-[var(--fx-accent-ink)]" />
                  </Link>
                ) : null}
                {match.convertedLeadId ? (
                  <Link href={`/leads/${match.convertedLeadId}`} className={`${styles.chip} pr-2.5 hover:border-[var(--fx-accent)]`}>
                    {t("viewLead")}
                    <ArrowUpRight size={14} aria-hidden className="text-[var(--fx-accent-ink)]" />
                  </Link>
                ) : null}
              </>
            ) : undefined
          }
        />
      </HeadBand>

      {detail.campaign.dryRun ? (
        <p className="rounded-xl border border-border border-l-2 border-l-[var(--fx-warn)] bg-[var(--fx-surface)] px-4 py-3 text-sm">{t("dryRunBlocked")}</p>
      ) : null}

      <MetricStrip label={t("scoreBreakdown")} metrics={metrics} />

      <RecordColumns
        work={
          <>
            {/* The five components that decided the score, which the module
                advertises as its explainability and rendered nowhere. */}
            {view !== "signals" ? (
              <RecordCard id="score" title={t("scoreBreakdown")} head={scoreHead}>
                <div className="px-5 py-4">
                  {/* `max`, not `share`: the percentage-of-total `share` printed was a
                      second denominator under a header that already reads `/100`. */}
                  <FluidBarList max={100} rows={scoreRows} emptyLabel={<p className="text-sm text-muted-foreground">{t(view === "unscored" ? "noScoreYet" : "noContributions")}</p>} />
                </div>
              </RecordCard>
            ) : (
              <RecordCard id="score" title={t("signalContributions")} head={scoreHead}>
                {/* Twelve grey pills each ending in "+7" is a bar chart somebody
                    has to add up by eye. */}
                <div className="px-5 py-4">
                  <FluidBarList
                    limit={10}
                    rows={[...contributions].map(([label, points]) => ({ label, value: points, valueLabel: `+${points}` }))}
                    emptyLabel={<EmptyState bare headingLevel={3} title={t("noContributions")} />}
                  />
                </div>
              </RecordCard>
            )}
          </>
        }
        facts={
          <>
            <RecordCard title={t("details")}>
              <Facts>
                <Fact label={t("table.campaign")}>
                  <Link href={`/acquisition?campaign=${detail.campaign.id}`} className="hover:text-accent-700">{detail.campaign.name}</Link>
                </Fact>
                <Fact label={t("location")}>{detail.prospect.primaryLocation ?? <Unset>—</Unset>}</Fact>
                <Fact label={t("table.status")}>
                  <ProspectStatusBadge status={match.status} label={t(`statuses.${match.status}`)} />
                </Fact>
                <Fact label={t("owner")}>{owner ? <Person name={owner.name} hue={personHue(owner.id)} person={owner.id} size="xs" /> : <Unset>{tc("unassigned")}</Unset>}</Fact>
                <Fact label={t("scorePolicy")}>{t("policyVersion", { version: match.scorePolicyVersion })}</Fact>
              </Facts>
            </RecordCard>
            <RecordCard title={t("identityClaims")}>
              {detail.identityClaims.length === 0 ? (
                <p className="px-5 py-4 text-sm text-muted-foreground">{t("noIdentityClaims")}</p>
              ) : (
                <Facts>
                  {detail.identityClaims.map((claim) => (
                    <Fact key={claim.id} label={claim.claimType.replaceAll("_", " ")}>
                      <Badge tone={claim.confidence === "strong" ? "good" : "outline"}>{claim.confidence}</Badge>
                    </Fact>
                  ))}
                </Facts>
              )}
            </RecordCard>
          </>
        }
        history={
          // Built like a record's Activity, so it stretches down to the cards
          // beside it (RecordColumns) and its list scrolls inside it.
          <section className="fx-card flex flex-col overflow-hidden">
            <CardHead title={t("evidence")} />
            {detail.evidenceRevisions.length === 0 ? (
              <div className="px-5 py-4">
                <EmptyState bare headingLevel={3} title={t("noEvidence")} hint={t("noEvidenceHint")} />
              </div>
            ) : (
              <div className="flex-auto overflow-y-auto overscroll-contain">
                <ol className="max-h-[min(70dvh,640px)] divide-y divide-border/60">
                  {detail.evidenceRevisions.map(({ revision, sourceType }) => {
                    const payload = revision.normalizedPayload;
                    return (
                      <li key={revision.id} className="grid grid-cols-[32px_minmax(0,1fr)] gap-3 px-5 py-4">
                        <span className="grid size-8 place-items-center rounded-full bg-[var(--fx-accent-soft)] text-[var(--fx-accent-ink)]">
                          <BriefcaseBusiness size={15} aria-hidden />
                        </span>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <p className="min-w-0 text-sm font-medium">{String(payload.jobTitle ?? payload.title ?? payload.companyName ?? "Source observation")}</p>
                            <Badge tone="outline">{sourceType.replaceAll("_", " ")}</Badge>
                          </div>
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            {String(payload.location ?? "Global")} · {formatDateTime(revision.sourcePublishedAt ?? revision.observedAt, locale)}
                          </p>
                          <p className="mt-2 line-clamp-4 text-sm text-muted-foreground">
                            {String(payload.descriptionExcerpt ?? payload.description ?? "Structured evidence captured with immutable provenance.")}
                          </p>
                          <p className="mt-2 font-mono text-[11px] text-muted-foreground">
                            Revision {revision.id} · {revision.payloadHash.slice(0, 12)}
                          </p>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </div>
            )}
          </section>
        }
      />
    </div>
    </ModalRecord>
  );
}
