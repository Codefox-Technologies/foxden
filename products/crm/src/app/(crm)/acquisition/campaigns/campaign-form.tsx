"use client";

import { useState } from "react";
import { useActionState } from "@/components/toasts";
import { Switch } from "@brand/react/Choice";
import { Button, Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import type { AcquisitionSignalPack } from "@/modules/acquisition/sectors";
import { SignalPacksEditor } from "./signal-packs-editor";
import { saveCampaignAction } from "../actions";
import type { ActionState } from "@codefox/shared/http/action";

interface Option { id: string; name: string; brandId?: string }
interface RevisionValue {
  marketPolicy: Record<string, unknown>;
  signalPacks: AcquisitionSignalPack[];
  sourceConfiguration: Record<string, unknown>;
  eligibilityPolicy: Record<string, unknown>;
  scoringPolicy: Record<string, unknown>;
  decisionPolicy: Record<string, unknown>;
}
interface CampaignValue {
  id: string; name: string; description: string | null; brandId: string;
  targetPipelineId: string; defaultOwnerId: string | null; modelVersion: number;
  /** What an accepted prospect becomes (PART-16). */
  acceptAs: "lead" | "deal";
  cadenceMinutes: number; enabled: boolean; dryRun: boolean;
}

export const SOURCE_OPTIONS = [
  ["crm_engagement", "CRM engagement", "First-party inbound, email, meeting and relationship signals"],
  // The roles searched are the signal packs' (N6): no team's ideal customer in the words here.
  ["linkedin_jobs", "Relevant hiring", "Job posts that match the campaign's signal packs"],
] as const;

export function CampaignForm({ campaign, revision, starterPacks = [], brands, pipelines, users, cancelHref = "/acquisition/campaigns", enabledSources, acceptWords }: {
  campaign?: CampaignValue; revision?: RevisionValue | null; brands: Option[]; pipelines: Option[]; users: Option[]; cancelHref?: string;
  /** "When a prospect is accepted" in the instance's words for a lead and an opportunity (PART-16): the catalogue's, read on the server. */
  acceptWords: { label: string; hint: string; lead: string; deal: string };
  /** A new campaign's packs to start from: the campaign revised last (`latestSignalPacks`), else none. */
  starterPacks?: readonly AcquisitionSignalPack[];
  /**
   * The source types `features.acquisitionAdapter` actually accepts, resolved
   * on the server. This used to be hardcoded as "everything except
   * launch_feed", which disagreed with the five env flags in both directions:
   * turning a flag on did nothing here, and turning one off left the form
   * offering a source saveCampaignAction then refused. Required, so a new render
   * page cannot forget to resolve it and silently reintroduce the hardcode.
   */
  enabledSources: readonly string[];
}) {
  const [state, action, pending] = useActionState<ActionState, FormData>(saveCampaignAction, {});
  const [brandId, setBrandId] = useState(campaign?.brandId ?? brands[0]?.id ?? "");
  const [sources, setSources] = useState<string[]>(() => {
    const configured = (revision?.sourceConfiguration.sources as Array<{ sourceType: string; enabled: boolean }> | undefined) ?? [];
    const saved = configured.filter((source) => source.enabled).map((source) => source.sourceType);
    // Filtered even for a saved revision: an adapter turned off since the
    // campaign was written must not come back pre-ticked into a save the
    // server will reject.
    return (saved.length ? saved : ["crm_engagement", "linkedin_jobs"])
      .filter((source) => enabledSources.includes(source));
  });
  const initialPacks = revision?.signalPacks ?? starterPacks;
  const [packCount, setPackCount] = useState(initialPacks.length);
  const market = revision?.marketPolicy ?? {};
  const scoring = revision?.scoringPolicy as { weights?: Record<string, number> } | undefined;
  const decision = revision?.decisionPolicy ?? {};
  const eligibility = revision?.eligibilityPolicy ?? {};
  const selectedPipelines = pipelines.filter((pipeline) => !pipeline.brandId || pipeline.brandId === brandId);
  const estimatedRequests = sources.reduce((total, source) => total + (source === "linkedin_jobs" ? 20 : 50), 0);

  if (campaign && campaign.modelVersion !== 2) {
    return <div className="rounded-xl border border-border border-l-2 border-l-[var(--fx-warn)] bg-[var(--fx-surface)] px-4 py-3 text-sm"><strong className="font-semibold">Legacy campaign is read-only.</strong><p className="mt-1 text-muted-foreground">Create a V2 campaign to use ICP signals. Historical configuration and runs remain available for audit.</p></div>;
  }

  return <form action={action} className="space-y-5">
    {campaign ? <input type="hidden" name="campaignId" value={campaign.id} /> : null}
    <FormSection step="1" title="Campaign basics" hint="Name the strategy and choose where qualified accounts enter sales.">
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Name"><Input name="name" required defaultValue={campaign?.name} autoFocus placeholder="US SaaS founders Q3" /></Field>
        <Field label="Owner"><Select name="defaultOwnerId" defaultValue={campaign?.defaultOwnerId ?? ""}><option value="">Unassigned</option>{users.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}</Select></Field>
        <Field label="Brand"><Select name="brandId" value={brandId} onChange={(event) => setBrandId(event.target.value)}>{brands.map((brand) => <option key={brand.id} value={brand.id}>{brand.name}</option>)}</Select></Field>
        <Field label="Pipeline"><Select name="targetPipelineId" required defaultValue={campaign?.targetPipelineId ?? selectedPipelines[0]?.id}>{selectedPipelines.map((pipeline) => <option key={pipeline.id} value={pipeline.id}>{pipeline.name}</option>)}</Select></Field>
        {/* PART-16: a lead works through the funnel; an opportunity goes straight onto the pipeline. */}
        <Field label={acceptWords.label} hint={acceptWords.hint}><Select name="acceptAs" defaultValue={campaign?.acceptAs ?? "lead"}><option value="lead">{acceptWords.lead}</option><option value="deal">{acceptWords.deal}</option></Select></Field>
      </div>
      <div className="mt-4"><Field label="Strategy note"><Textarea name="description" rows={3} defaultValue={campaign?.description ?? ""} placeholder="What accounts this targets and why" /></Field></div>
    </FormSection>

    <FormSection step="2" title="Market" hint="No country is assumed. Choose the English-first markets and account shape explicitly.">
      <div className="grid gap-4 md:grid-cols-3">
        <Field label="Countries" hint="Comma or line separated"><Textarea name="marketCountries" required rows={3} defaultValue={asLines(market.countries)} placeholder={"United States\nUnited Kingdom"} /></Field>
        <Field label="Regions" hint="Optional broader markets"><Textarea name="marketRegions" rows={3} defaultValue={asLines(market.regions)} placeholder={"Western Europe\nAustralia and New Zealand"} /></Field>
        <div className="grid grid-cols-2 gap-3"><Field label="Minimum team"><Input name="minCompanySize" type="number" min={1} defaultValue={Number(market.minCompanySize ?? 1)} placeholder="1" /></Field><Field label="Maximum team"><Input name="maxCompanySize" type="number" min={1} defaultValue={Number(market.maxCompanySize ?? 20)} placeholder="20" /></Field><Field label="Language"><Select name="salesLanguage" defaultValue={String(market.salesLanguage ?? "en")}><option value="en">English</option></Select></Field><Field label="Segment"><Select name="segment" defaultValue={String(market.segment ?? "core")}><option value="core">Core</option><option value="adjacent">Adjacent</option></Select></Field></div>
      </div>
      {/* Nothing reads timezones. An edit carries the saved value through; a new campaign stores none. */}
      <input type="hidden" name="timezones" value={asLines(market.timezones)} />
    </FormSection>

    <FormSection step="3" title="Signal packs" hint="Your ideal customer: what a prospect is scored against. Each pack is a family of concepts, each concept the terms that show it and the points it earns.">
      <SignalPacksEditor initial={initialPacks} onCount={setPackCount} />
    </FormSection>

    <FormSection step="4" title="Sources and budgets" hint="Adapters degrade independently.">
      <div className="grid gap-3 md:grid-cols-2">{SOURCE_OPTIONS.map(([key, label, hint]) => { const disabled = !enabledSources.includes(key); return <label key={key} className={OPTION_CARD}><input type="checkbox" name="sourceKeys" value={key} checked={sources.includes(key)} disabled={disabled} onChange={() => setSources(toggle(sources, key))} className="mt-1 size-4 accent-primary" /><span className="min-w-0 flex-1"><strong className="text-sm font-medium">{label}</strong><span className="mt-1 block text-xs text-muted-foreground">{hint}</span><span className="mt-3 grid grid-cols-2 gap-2"><Input name={`sourceRunBudget:${key}`} type="number" min={1} defaultValue={key === "linkedin_jobs" ? 20 : 50} disabled={!sources.includes(key)} placeholder="50" /><Input name={`sourceDailyBudget:${key}`} type="number" min={1} defaultValue={key === "linkedin_jobs" ? 200 : 500} disabled={!sources.includes(key)} placeholder="500" /></span></span></label>; })}</div>
      <div className="mt-4 rounded-xl border border-border border-l-2 border-l-[var(--fx-accent)] bg-[var(--fx-accent-soft)] px-4 py-3 text-sm"><strong className="font-semibold">Pre-launch estimate: {estimatedRequests} logical requests per run</strong><p className="mt-1 text-xs text-muted-foreground">English markets, structured provenance, no LinkedIn description fan-out. Enablement is blocked by missing market, sources, or signal packs.</p></div>
    </FormSection>

    <FormSection step="5" title="Decision policy" hint="Eligibility and identity are gates. They never add commercial priority points.">
      <div className="grid gap-4 md:grid-cols-3"><Field label="Minimum identity"><Select name="minimumIdentityConfidence" defaultValue={String(eligibility.minimumIdentityConfidence ?? "corroborated")}><option value="corroborated">Corroborated</option><option value="strong">Strong only</option></Select></Field><Field label="Maximum evidence age (days)"><Input name="maximumEvidenceAgeDays" type="number" min={1} max={365} defaultValue={Number(eligibility.maximumEvidenceAgeDays ?? 30)} placeholder="30" /></Field><Field label="Cadence (minutes)"><Input name="cadenceMinutes" type="number" min={30} defaultValue={campaign?.cadenceMinutes ?? 360} placeholder="360" /></Field></div>
      <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-5">{[["weightAccountFit","Account fit",25,"accountFit"],["weightPainIntent","Pain & intent",30,"painIntent"],["weightTimingMomentum","Timing",20,"timingMomentum"],["weightTechnicalFit","Technical fit",15,"technicalFit"],["weightEngagement","Engagement",10,"engagement"]].map(([name,label,fallback,key]) => <Field key={String(name)} label={String(label)}><Input name={String(name)} type="number" min={0} max={100} defaultValue={scoring?.weights?.[String(key)] ?? Number(fallback)} placeholder="25" /></Field>)}</div>
      <div className="mt-4 grid grid-cols-2 gap-4 md:grid-cols-4"><Field label="Review threshold"><Input name="reviewThreshold" type="number" defaultValue={Number(decision.reviewThreshold ?? 60)} placeholder="60" /></Field><Field label="Ready threshold"><Input name="readyThreshold" type="number" defaultValue={Number(decision.readyThreshold ?? 80)} placeholder="80" /></Field><Field label="Daily ready cap"><Input name="dailyCap" type="number" min={1} max={100} defaultValue={Number(decision.dailyCap ?? 10)} placeholder="10" /></Field><Field label="Review sample rate"><Input name="reviewSampleRate" type="number" min={0} max={1} step={0.05} defaultValue={Number(decision.reviewSampleRate ?? 0.1)} placeholder="0.1" /></Field></div>
    </FormSection>

    <FormSection step="6" title="Review and launch" hint="Start in dry-run. Source health, identity, geography and budget gates remain enforced server-side.">
      <div className="grid gap-3 sm:grid-cols-2"><Toggle name="dryRun" label="Dry-run shadow mode" hint="Collect and score without releasing prospects to sales." defaultChecked={campaign?.dryRun ?? Boolean(decision.dryRun ?? true)} /><Toggle name="enabled" label="Enable collection" hint="Run only after the strategy passes validation." defaultChecked={campaign?.enabled ?? false} /></div>
    </FormSection>

    <div className="fx-card sticky bottom-3 z-10 flex flex-wrap items-center gap-3 px-5 py-3 shadow-lg"><span className="text-sm font-medium text-danger-600" role="alert">{state.error}</span><div className="ml-auto flex gap-2"><LinkButton href={cancelHref} variant="ghost">Cancel</LinkButton><Button variant="primary" type="submit" disabled={pending || packCount === 0 || sources.length === 0}>{pending ? "Saving..." : "Save V2 campaign"}</Button></div></div>
  </form>;
}

// A step of the form as a card, its head on a rule as on every record page:
// the number in the accent, what the step decides and a line on why.
function FormSection({ step, title, hint, children }: { step: string; title: string; hint: string; children: React.ReactNode }) { return <section className="fx-card overflow-hidden"><div className="flex items-start gap-3 border-b border-border px-5 py-3.5"><span aria-hidden className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full bg-[var(--fx-accent-soft)] text-xs font-semibold tabular-nums text-[var(--fx-accent-ink)]">{step}</span><div className="min-w-0"><h2 className="text-base font-semibold"><span className="sr-only">Step {step}: </span>{title}</h2><p className="mt-0.5 text-xs text-muted-foreground">{hint}</p></div></div><div className="p-5">{children}</div></section>; }
// A choice drawn as a card or a chip: the box decides, and a ticked one wears the accent.
export const OPTION_CARD = "flex cursor-pointer gap-3 rounded-xl border border-border bg-[var(--fx-surface)] p-4 transition-colors hover:border-accent-300 has-[:checked]:border-[var(--fx-accent)] has-[:checked]:bg-[var(--fx-accent-soft)]";
function Toggle({ name, label, hint, defaultChecked }: { name: string; label: string; hint: string; defaultChecked: boolean }) { return <Switch name={name} label={label} description={hint} defaultChecked={defaultChecked} className={OPTION_CARD} />; }
function asLines(value: unknown): string { return Array.isArray(value) ? value.join("\n") : ""; }
function toggle(values: string[], value: string): string[] { return values.includes(value) ? values.filter((item) => item !== value) : [...values, value]; }
