"use client";

import { DatePicker } from "@brand/react/DateField";
import { useEffect, useRef, useState } from "react";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import { Field } from "@/components/ui";
import { ModalFooter } from "@/components/modal";
import { setCallTargetAction, setTargetAction, type TargetState } from "./actions";
import { Select } from "@brand/react/controls";
import { toast } from "@brand/react/toast-store";

const inputCls = "fx-input";

/**
 * Set one target, in the Set a revenue target dialog. It closes once the
 * target is saved; the list under it reads the new one straight away.
 *
 * The rep picker is hidden until the scope is a rep, because the team target is
 * the one almost every workspace sets and asking "which rep?" first makes the
 * common case read like the exception.
 */
export function TargetForm({
  reps,
  today,
  currencies,
  defaultCurrency,
  help,
}: {
  reps: Array<{ id: string; name: string | null; email: string }>;
  /** The instance's configured currencies, loaded by the page. */
  currencies: string[];
  defaultCurrency: string;
  /** Server-rendered so the default period does not depend on the reader's clock. */
  today: string;
  /** The rules, read above the fields. */
  help: string;
}) {
  const [state, action, pending] = useActionState<TargetState, FormData>(setTargetAction, {});
  const [scope, setScope] = useState<"team" | "rep">("team");
  const formRef = useRef<HTMLFormElement>(null);
  useCloseDialogOnSuccess(formRef, pending, state.error, false);
  // The dialog closes on a save, so the line that said so is a toast now.
  useEffect(() => {
    if (state.saved) toast(`Target ${state.saved}. The dashboard reads it straight away.`, { tone: "success" });
  }, [state]);

  return (
    <form ref={formRef} action={action} className="space-y-4">
      <p className="text-xs leading-relaxed text-muted-foreground">{help}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Whose">
          <Select name="scope" value={scope} onChange={(e) => setScope(e.target.value as "team" | "rep")}>
            <option value="team">The team</option>
            <option value="rep">One rep</option>
          </Select>
        </Field>
        {scope === "rep" ? (
          <Field label="Rep">
            <Select name="ownerId" required>
              <option value="">Pick someone…</option>
              {reps.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name ?? r.email}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        <Field label="Period">
          <Select name="period" defaultValue="month">
            <option value="month">Month</option>
            <option value="quarter">Quarter</option>
            <option value="year">Year</option>
          </Select>
        </Field>
        <Field label="Any date in it">
          <DatePicker name="periodStart" required defaultValue={today} />
        </Field>
        <Field label="Target">
          <input name="amount" required inputMode="decimal" placeholder="250000" className={inputCls} />
        </Field>
        <Field label="Currency">
          <Select name="currency" defaultValue={defaultCurrency}>
            {currencies.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <ModalFooter label="Save target" pending={pending} error={state.error} />
    </form>
  );
}

/** Set one calling target: calls a day or a week, for the team or a rep. */
export function CallTargetForm({
  reps,
  help,
}: {
  reps: Array<{ id: string; name: string | null; email: string }>;
  /** The rules, read above the fields. */
  help: string;
}) {
  const [state, action, pending] = useActionState<TargetState, FormData>(setCallTargetAction, {});
  const [scope, setScope] = useState<"team" | "rep">("team");
  const formRef = useRef<HTMLFormElement>(null);
  useCloseDialogOnSuccess(formRef, pending, state.error, false);
  useEffect(() => {
    if (state.saved) toast(`Calling target ${state.saved}. The Overview reads it straight away.`, { tone: "success" });
  }, [state]);

  return (
    <form ref={formRef} action={action} className="space-y-4">
      <p className="text-xs leading-relaxed text-muted-foreground">{help}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Whose">
          <Select name="scope" value={scope} onChange={(e) => setScope(e.target.value as "team" | "rep")}>
            <option value="team">The team</option>
            <option value="rep">One rep</option>
          </Select>
        </Field>
        {scope === "rep" ? (
          <Field label="Rep">
            <Select name="ownerId" required>
              <option value="">Pick someone…</option>
              {reps.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name ?? r.email}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        <Field label="Per">
          <Select name="period" defaultValue="day">
            <option value="day">Day</option>
            <option value="week">Week</option>
          </Select>
        </Field>
        <Field label="Calls">
          <input name="calls" type="number" required min={0} max={10000} step={1} placeholder="50" className={inputCls} />
        </Field>
      </div>
      <ModalFooter label="Save calling target" pending={pending} error={state.error} />
    </form>
  );
}
