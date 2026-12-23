import Link from "next/link";
import { buttonClass } from "@brand/react/controls";
import { Checkbox } from "@brand/react/Choice";

import { FormGrid } from "@brand/react/FormLayout";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { EmptyState } from "@brand/react/feedback";
import { ActionForm } from "@/components/action-form";
import { ConsoleRowActions } from "@/components/row-actions";
import { appDisplayName } from "@/components/app-mark";
import { Badge, Card, Field, Input, Mono, Select } from "@/components/ui";
import { DEFAULT_LIMITS, type AppLimits } from "@/modules/llm/limits";
import type { AudioTier } from "@/modules/llm/audio-routing";
import { EVALUATION_REQUIRED } from "@/modules/llm/evaluated";
import { offersImages } from "@/modules/llm/readiness";
import { modelsByProvider, speechModels, embeddingModels, imageModels, transcriptionModels } from "@/modules/llm/pricing";
import { PROVIDERS, isChatProvider, type ProviderId } from "@/modules/llm/providers";
import {
  resetLlmRoutingPolicyAction,
  updateLlmAppLimitsAction,
  updateLlmAudioRoutingAction,
  updateLlmRoutingPolicyAction,
} from "../actions";
import type { TierRow } from "./app-routing";
import { updateLlmImagesAction } from "./image-actions";
import { resetEvaluationWarning } from "./evaluated-models";

/**
 * Apart from the page so a test can render them without a database. `canWrite` decides what is drawn;
 * `requireOwner()` in every action is the authority.
 */

const TIER_HELP: Record<TierRow["tier"], string> = {
  fast: "Quick, cheap chat completions.",
  best: "The strongest chat model, for work that justifies the cost.",
  realtime: "Live, in-call assistance where latency matters.",
  transcribe: "Speech to text, for call and meeting audio.",
  speak: "Text to speech, for spoken prompts.",
  embed: "Text to vectors, for hybrid search.",
  image: "A picture from a prompt, for emails.",
};

/**
 * Pictures have their own switch, saved on its own, so they can stop while the rest of the product's AI goes
 * on.
 */
export function AppCeilingsCard({
  app,
  limits,
  canWrite,
}: {
  app: AppId;
  limits: AppLimits;
  canWrite: boolean;
}) {
  const spendUsd = (limits.monthlySpendLimitMicroUsd / 1_000_000).toFixed(2);
  const defaultCalls = DEFAULT_LIMITS.dailyCallLimit;
  const defaultSpend = DEFAULT_LIMITS.monthlySpendLimitMicroUsd / 1_000_000;
  return (
    <Card
      title="Ceilings"
      // Said only when it prevents a mistake: saving writes the defaults as this product's own.
      subtitle={limits.configured ? undefined : "Built-in defaults apply. Saving makes them this product's own."}
    >
      {canWrite ? (
        <div className="px-4 py-4">
          <ActionForm action={updateLlmAppLimitsAction} submitLabel="Save ceilings" tone="primary">
            <input type="hidden" name="app" value={app} />
            <FormGrid columns={3}>
              <Field label="AI" hint="Off refuses every AI request this product makes.">
                <Select name="enabled" required aria-label="AI for this product" defaultValue={limits.enabled ? "true" : "false"}>
                  <option value="true">On</option>
                  <option value="false">Off</option>
                </Select>
              </Field>
              <Field label="Calls per day" hint={`Blank uses ${defaultCalls.toLocaleString()}.`}>
                <Input
                  name="dailyCallLimit"
                  type="number"
                  min={1}
                  step={1}
                  placeholder={String(defaultCalls)}
                  defaultValue={limits.dailyCallLimit}
                />
              </Field>
              <Field label="Spend cap, 30 days (USD)" hint={`Blank uses $${defaultSpend}.`}>
                <Input
                  name="monthlySpendLimitUsd"
                  type="number"
                  min="0.01"
                  step="0.01"
                  placeholder={String(defaultSpend)}
                  defaultValue={spendUsd}
                />
              </Field>
            </FormGrid>
          </ActionForm>
        </div>
      ) : (
        <dl className="grid gap-4 px-4 py-4 text-sm sm:grid-cols-3">
          <ReadValue label="AI" value={limits.enabled ? "On" : "Off"} />
          <ReadValue label="Calls per day" value={limits.dailyCallLimit.toLocaleString()} />
          <ReadValue label="Spend cap, 30 days" value={`$${spendUsd}`} />
          {offersImages(app) && <ReadValue label="Pictures" value={limits.imagesEnabled ? "On" : "Off"} />}
        </dl>
      )}
      {canWrite && offersImages(app) && (
        <div className="border-t border-line px-4 py-4">
          <ActionForm action={updateLlmImagesAction} submitLabel="Save pictures" submitAriaLabel="Save pictures for this product">
            <input type="hidden" name="app" value={app} />
            <FormGrid columns={3}>
              <Field label="Pictures" hint="Off refuses every picture this product asks for; the rest of its AI carries on.">
                <Select name="imagesEnabled" required aria-label="Pictures for this product" defaultValue={limits.imagesEnabled ? "true" : "false"}>
                  <option value="true">On</option>
                  <option value="false">Off</option>
                </Select>
              </Field>
            </FormGrid>
          </ActionForm>
        </div>
      )}
    </Card>
  );
}

function ReadValue({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-muted-fg">{label}</dt>
      <dd className="mt-1 text-fg">{value}</dd>
    </div>
  );
}

export function AppRoutingCard({
  app,
  tiers,
  configured,
  markedModels,
  canWrite,
}: {
  app: AppId;
  tiers: TierRow[];
  configured: readonly string[];
  /** `evaluatedKey(app, tier, model)` of every model marked evaluated, for the reset's confirmation. */
  markedModels: ReadonlySet<string>;
  canWrite: boolean;
}) {
  return (
    <Card title="Routing">
      <ul>
        {tiers.map((row) => (
          <li key={row.tier} className="border-b border-line px-4 py-4 last:border-b-0">
            <TierSection
              app={app}
              row={row}
              configured={configured}
              markedModels={markedModels}
              canWrite={canWrite}
            />
          </li>
        ))}
      </ul>
    </Card>
  );
}

function TierSection({
  app,
  row,
  configured,
  markedModels,
  canWrite,
}: {
  app: AppId;
  row: TierRow;
  configured: readonly string[];
  markedModels: ReadonlySet<string>;
  canWrite: boolean;
}) {
  const vendor = row.provider ? PROVIDERS[row.provider].label : null;
  const requirement = EVALUATION_REQUIRED.find((pair) => pair.app === app && pair.tier === row.tier);
  return (
    <section aria-label={`${appDisplayName(app)} ${row.tier} routing`} className="grid gap-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="text-sm font-medium text-fg">{row.tier}</h3>
        <span className="fx-hint">{TIER_HELP[row.tier]}</span>
        <div className="ml-auto flex items-center gap-2">
          {row.overridden && <Badge tone="brand">chosen</Badge>}
          {row.provider === null && <Badge tone="warn">unknown model</Badge>}
          {row.provider !== null && !row.keySet && <Badge tone="warn">{`${vendor}: no key`}</Badge>}
          {canWrite && row.overridden && (
            // Confirmed, because it silently changes which model bills the next call. Outside the Save form: a form cannot
            // hold another.
            <ConsoleRowActions
              label={`Actions for ${row.tier} routing`}
              actions={[
                {
                  label: "Reset to built-in",
                  action: resetLlmRoutingPolicyAction,
                  fields: { app, tier: row.tier },
                  confirm: `Reset ${appDisplayName(app)}/${row.tier} to the built-in fallback?\n\nThe next call for this pair is served by the built-in default model, ${row.fallbackModel}, not ${row.model}.${row.kind === "chat" ? resetEvaluationWarning(app, row.tier, row.fallbackModel, markedModels) : ""}`,
                },
              ]}
            />
          )}
        </div>
      </div>

      {row.retired && (
        // The chosen model was shut down by its vendor and the gateway already uses the default, so the owner is told.
        <p className="fx-hint">
          <Mono>{row.retired}</Mono> was chosen here, but its vendor no longer offers it, so this tier uses <Mono>{row.model}</Mono>. Choose
          another model and save to make that your own choice.
        </p>
      )}
      {canWrite ? (
        <ActionForm
          action={row.kind === "audio" ? updateLlmAudioRoutingAction : updateLlmRoutingPolicyAction}
          submitLabel="Save"
          // Named for its tier, so a list of the page's controls does not read "Save, Save, Save".
          submitAriaLabel={`Save ${row.tier} routing`}
        >
          <input type="hidden" name="app" value={app} />
          <input type="hidden" name="tier" value={row.tier} />
          <FormGrid>
            <Field label="Model">
              <Select name="model" required defaultValue={row.model} aria-label={`Model for ${row.tier}`}>
                <ModelOptions row={row} configured={configured} />
              </Select>
            </Field>
            {row.kind === "chat" && (
              <Field label="Max output tokens">
                <Input
                  aria-label={`Max output tokens for ${row.tier}`}
                  name="maxOutputTokens"
                  type="number"
                  min={1}
                  step={1}
                  required
                  defaultValue={row.maxOutputTokens ?? undefined}
                />
              </Field>
            )}
          </FormGrid>
          {/* Shown only once the save has warned, so ticking it is a decision made with the warning on screen. */}
          {requirement && (
            <Checkbox className="mt-4" name="routeAnyway" label={<>Route anyway, even to a model not marked evaluated: this tier writes {requirement.answers}</>} />
          )}
        </ActionForm>
      ) : (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-fg">
          <Mono>{row.model}</Mono>
          {vendor && <span>{vendor}</span>}
          {row.maxOutputTokens !== null && <span>up to {row.maxOutputTokens.toLocaleString()} tokens out</span>}
        </p>
      )}
    </section>
  );
}

/** Only models the tier may route to, with the one in force always present. */
function ModelOptions({ row, configured }: { row: TierRow; configured: readonly string[] }) {
  const label = (provider: ProviderId) =>
    `${PROVIDERS[provider].label}${configured.includes(provider) ? "" : " (key not set)"}`;

  if (row.kind === "audio") {
    const tier = row.tier as AudioTier;
    const models =
      tier === "transcribe" ? transcriptionModels() : tier === "embed" ? embeddingModels() : tier === "image" ? imageModels() : speechModels();
    return (
      <>
        {models.map(({ model, provider }) => (
          <option key={model} value={model} disabled={!configured.includes(provider) && model !== row.model}>
            {model}, {PROVIDERS[provider].label}
            {configured.includes(provider) ? "" : " (key not set)"}
          </option>
        ))}
      </>
    );
  }

  const groups = modelsByProvider().filter(({ provider }) => isChatProvider(PROVIDERS[provider]));
  return (
    <>
      {groups.map(({ provider, models }) => (
        // Unreachable vendors stay visible and unselectable, with the reason in the label, so `disabled` is never the
        // only signal. The server refuses one anyway (policy.ts). The model in force is never disabled, so the form
        // opens on it.
        <optgroup key={provider} label={label(provider)}>
          {models.map((model) => (
            <option key={model} value={model} disabled={!configured.includes(provider) && model !== row.model}>
              {model}
            </option>
          ))}
        </optgroup>
      ))}
    </>
  );
}

export function GatewayNotConfigured() {
  return (
    <Card>
      <div className="px-4 py-8">
        <EmptyState bare title="No AI provider yet" hint="Add a key to set this product's limits and models." action={<Link href="/usage#providers" className={buttonClass({ variant: "primary" })}>Add a key</Link>} />
      </div>
    </Card>
  );
}
