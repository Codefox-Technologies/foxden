
import { FormGrid } from "@brand/react/FormLayout";

import { IdentCell, THead, TBody, Tr } from "@brand/react/Table";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { ActionForm } from "@/components/action-form";
import { ConsoleRowActions } from "@/components/row-actions";
import { appDisplayName } from "@/components/app-mark";
import { Badge, Disclosure, Field, Mono, Select, TableWrap, Td, Th, When } from "@/components/ui";
import {
  EVALUABLE_TIERS,
  EVALUATION_REQUIRED,
  type EvaluatedModelRow,
  type EvaluationRequirement,
} from "@/modules/llm/evaluated";
import { modelsByProvider } from "@/modules/llm/pricing";
import { PROVIDERS, isChatProvider } from "@/modules/llm/providers";
import { markLlmModelEvaluatedAction, unmarkLlmModelEvaluatedAction } from "../actions";

type RequiredPair = EvaluationRequirement & { model: string };

export const evaluatedKey = (app: string, tier: string, model: string) => `${app}:${tier}:${model}`;

/**
 * Culpeo sends a visitor reply only when the gateway answers `evaluated: true`, which it does only for a model
 * marked here (`modules/llm/evaluated.ts`).
 */
export function EvaluatedModels({
  rows,
  required,
  canWrite,
  app,
}: {
  rows: EvaluatedModelRow[];
  required: RequiredPair[];
  canWrite: boolean;
  app: AppId;
}) {
  // Only a product whose answers go out unreviewed needs a model vouched for.
  if (required.length === 0 && rows.length === 0) return null;
  const marked = new Set(rows.map((row) => evaluatedKey(row.app, row.tier, row.model)));
  const lacking = required.filter((pair) => !marked.has(evaluatedKey(pair.app, pair.tier, pair.model))).length;
  const hint = lacking > 0 ? `${lacking} not evaluated` : rows.length === 0 ? "None marked" : `${rows.length} marked`;
  return (
    <Disclosure summary="Evaluated models" hint={hint} defaultOpen={lacking > 0}>
      <div className="grid gap-4">
        {required.length > 0 && (
          <ul className="grid gap-3">
            {required.map((pair) => {
              const ok = marked.has(evaluatedKey(pair.app, pair.tier, pair.model));
              return (
                <li key={`${pair.app}:${pair.tier}`} className="grid gap-2 text-sm">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="text-muted-fg">{pair.tier}</span>
                    <Mono>{pair.model}</Mono>
                    <Badge tone={ok ? "good" : "bad"} dot>
                      {ok ? "evaluated" : "not evaluated"}
                    </Badge>
                  </div>
                  {!ok && (
                    <p className="fx-hint">
                      {appDisplayName(pair.app)} {pair.withholds} until this model is marked evaluated, or the tier
                      moves to one that is.
                    </p>
                  )}
                  {canWrite && !ok && (
                    <ActionForm
                      action={markLlmModelEvaluatedAction}
                      submitLabel={`Mark ${pair.model} evaluated`}
                      size="sm"
                      confirm={`Mark ${pair.model} evaluated for ${appDisplayName(pair.app)}/${pair.tier}?\n\nFrom the next call it writes ${pair.answers} with nobody reviewing them. Mark it only once it has passed ${appDisplayName(pair.app)}'s evaluation.`}
                    >
                      <input type="hidden" name="app" value={pair.app} />
                      <input type="hidden" name="tier" value={pair.tier} />
                      <input type="hidden" name="model" value={pair.model} />
                    </ActionForm>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {rows.length === 0 ? (
          <p className="fx-hint">None marked yet.{canWrite && " Mark one below."}</p>
        ) : (
          <TableWrap stack>
            <caption className="sr-only">Evaluated models: who marked each one, and when.</caption>
            <THead>
              <Tr>
                <Th>Tier</Th>
                <Th>Model</Th>
                {canWrite && <Th><span className="sr-only">Actions</span></Th>}
              </Tr>
            </THead>
            <TBody>
              {rows.map((row) => {
                const live = required.find(
                  (pair) => pair.app === row.app && pair.tier === row.tier && pair.model === row.model,
                );
                return (
                  <Tr key={evaluatedKey(row.app, row.tier, row.model)}>
                    <Td className="fx-cell-primary">{row.tier}</Td>
                    <Td>
                      <IdentCell
                        title={row.model}
                        sub={
                          <span className="whitespace-normal">
                            Marked by {row.markedByName ?? row.markedByEmail ?? "a removed person"}, <When value={row.markedAt} />
                          </span>
                        }
                      />
                    </Td>
                    {canWrite && (
                      <Td className="text-right fx-cell-end">
                        <ConsoleRowActions
                          label={`Actions for ${row.model} on ${appDisplayName(row.app)}/${row.tier}`}
                          actions={[
                            {
                              label: "Unmark",
                              tone: "danger",
                              action: unmarkLlmModelEvaluatedAction,
                              fields: { app: row.app, tier: row.tier, model: row.model },
                              confirm: live
                                ? `Unmark ${row.model} for ${appDisplayName(row.app)}/${row.tier}?\n\nIt is the model this tier routes to now: from the next call ${appDisplayName(row.app)} ${live.withholds}.`
                                : `Unmark ${row.model} for ${appDisplayName(row.app)}/${row.tier}?\n\nThe gateway stops reporting it as evaluated for this tier.`,
                            },
                          ]}
                        />
                      </Td>
                    )}
                  </Tr>
                );
              })}
            </TBody>
          </TableWrap>
        )}

        {canWrite && (
          <ActionForm action={markLlmModelEvaluatedAction} submitLabel="Mark evaluated" tone="primary">
            <input type="hidden" name="app" value={app} />
            <FormGrid>
              <Field label="Tier">
                <Select name="tier" required defaultValue="">
                  <option value="" disabled>
                    Select a tier…
                  </option>
                  {EVALUABLE_TIERS.map((tier) => (
                    <option key={tier} value={tier}>
                      {tier}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Model" hint="Any chat model, even one no product uses yet.">
                <Select name="model" required defaultValue="">
                  <option value="" disabled>
                    Select a model…
                  </option>
                  {modelsByProvider()
                    .filter(({ provider }) => isChatProvider(PROVIDERS[provider]))
                    .map(({ provider, models }) => (
                      <optgroup key={provider} label={PROVIDERS[provider].label}>
                        {models.map((model) => (
                          <option key={model} value={model}>
                            {model}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                </Select>
              </Field>
            </FormGrid>
          </ActionForm>
        )}
      </div>
    </Disclosure>
  );
}

/** "" when the reset would not move an {@link EVALUATION_REQUIRED} pair onto a model nobody marked evaluated. */
export function resetEvaluationWarning(
  app: string,
  tier: string,
  fallbackModel: string,
  marked: ReadonlySet<string>,
): string {
  const pair = EVALUATION_REQUIRED.find((r) => r.app === app && r.tier === tier);
  if (!pair || marked.has(evaluatedKey(app, tier, fallbackModel))) return "";
  return `\n\n${fallbackModel} is not marked evaluated for this tier, so ${appDisplayName(pair.app)} ${pair.withholds} from the next call.`;
}
