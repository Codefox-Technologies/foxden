"use client";

import { useState } from "react";
import { ActionForm, refused } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Button, buttonClass, Select } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Textarea } from "@/packages/brand/react/inputs";
import type { ActionState } from "@codefox/shared/http/action.ts";
import type { AttemptAnswer } from "@/lib/studio/attempt";
import type { PickItem } from "@/app/(app)/studio/actions";
import { useAttempt } from "../attempt";
import { useSeenFirst } from "../sighting";
import { MaterialPicker, type PickTab } from "./MaterialPicker";
import { isGrowth, isMaterial, isQuote, PAGE_LIMITS, PRESS_ICON, type PressSource } from "./sources";
import "./press.css";

export interface PagePressProps {
  action: (prev: ActionState & AttemptAnswer, form: FormData) => Promise<ActionState & AttemptAnswer>;
  inbox?: string;
  tabs: PickTab[];
  pick: (tab: PickTab, q: string) => Promise<{ items: PickItem[]; unavailable: string[] }>;
  forms: Array<{ id: string; name: string }>;
  /** `starter:<id>` or `page:<id>`. */
  shapes: Array<{ value: string; label: string; group: "Starters" | "Pages" }>;
}

export function PagePress({ action, inbox, tabs, pick, forms, shapes }: PagePressProps) {
  const [picked, setPicked] = useState<PressSource[]>([]);
  const [picking, setPicking] = useState(false);
  const { attempt, renew, answered } = useAttempt();
  const seenFirst = useSeenFirst(picked.some(isMaterial) ? inbox : undefined);
  return (
    <ActionForm
      action={action}
      onSubmit={seenFirst}
      onSuccess={answered}
      onError={(state) => {
        refused(state);
        answered(state);
      }}
      messageAt="start"
      footer={
        <div className="growth-press-foot">
          <span className="growth-press-note">Drafts in your voice. Nothing is published until you say so.</span>
          <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Drafting a page, about forty seconds…">
            <Icon name="sparkles" size={14} /> Draft it
          </SubmitButton>
        </div>
      }
    >
      <div className="growth-stack" onChange={renew}>
        <input type="hidden" name="attempt" value={attempt} />
        <Field label="What is the page for?" required hint="Facts it needs and you do not give come back as [placeholders].">
          <Textarea
            name="brief"
            rows={3}
            autoGrow
            maxRows={10}
            maxLength={2000}
            showCount
            placeholder="The spring open day at the Columbus showroom: demonstrations, trade prices on the day, coffee"
          />
        </Field>
        <div className="growth-press-from">
          <span className="growth-press-from-label">From</span>
          <ul className="growth-press-chips" aria-label="What it writes from">
            {picked.map((s) => (
              <li key={s.id} className="growth-press-chip" data-kind={s.kind}>
                <span className="growth-press-chip-mark" aria-hidden="true">
                  <Icon name={PRESS_ICON[s.kind]} size={14} />
                </span>
                <span className="growth-press-chip-text">
                  <span className="growth-press-chip-title">{s.title}</span>
                  {s.sub ? <span className="growth-press-chip-sub">{s.sub}</span> : null}
                </span>
                <input type="hidden" name={isMaterial(s) ? "material_id" : isGrowth(s) ? "source_id" : "testimonial_id"} value={s.id} />
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="fx-btn-icon"
                  aria-label={`Remove ${s.title}`}
                  onClick={() => {
                    setPicked((l) => l.filter((x) => x.id !== s.id));
                    renew();
                  }}
                >
                  <Icon name="x" size={14} />
                </Button>
              </li>
            ))}
            <li>
              <Button type="button" size="sm" variant="ghost" onClick={() => setPicking(true)}>
                <Icon name="plus" size={14} /> Add
              </Button>
            </li>
          </ul>
        </div>
        <div className="growth-press-pair">
          <Field label="Put a sign-up form on it" optional>
            <Select name="form_id" defaultValue="">
              <option value="">No form</option>
              {forms.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Shape it like" optional>
            <Select name="shape_like" defaultValue="">
              <option value="">Its own shape</option>
              {(["Starters", "Pages"] as const).map((g) =>
                shapes.some((x) => x.group === g) ? (
                  <optgroup key={g} label={g}>
                    {shapes
                      .filter((x) => x.group === g)
                      .map((x) => (
                        <option key={x.value} value={x.value}>
                          {x.label}
                        </option>
                      ))}
                  </optgroup>
                ) : null,
              )}
            </Select>
          </Field>
        </div>
        {picked.some(isQuote) ? <p className="growth-press-line">Their words go on the page as they agreed them, with their name, placed by the studio.</p> : null}
      </div>
      <MaterialPicker
        open={picking}
        onClose={() => setPicking(false)}
        tabs={tabs}
        picked={picked}
        limits={PAGE_LIMITS}
        pick={pick}
        onAdd={(s) => {
          setPicked((l) => (l.some((x) => x.id === s.id) ? l : [...l, s]));
          renew();
        }}
      />
    </ActionForm>
  );
}
