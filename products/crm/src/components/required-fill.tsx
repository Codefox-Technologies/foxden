"use client";

import { useToastError } from "@/components/toasts";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useCallback, useState, useTransition, type ReactNode } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@brand/react/Dialog";
import { buttonClass } from "@brand/react/controls";
import { Field, Input } from "@/components/ui";
import { DateField, DateTimeField } from "@/components/fields";
import { dateTimeLocalToIso } from "@/modules/deals/datetime";
import { zoneOffsetForWallClock } from "@/common/time-zone";
import { CustomFieldInputs } from "@/components/record/custom-field-inputs";
import type { MissingField } from "@/modules/data-model/required";
import type { CustomField, CustomFieldType } from "@/modules/custom-fields/values";

/** What a refused move hands the popup: the sentence, the blank fields, the record, and how to save what is typed. */
interface FillAsk {
  sentence: string;
  missing: readonly MissingField[];
  /** The record's page, for a field this popup cannot ask for. */
  href: string;
  /** Saves the typed fields through the record's own action; a refusal is shown in the popup. */
  save: (form: FormData) => Promise<{ error?: string } | void>;
}

// The built-in fields a popup can ask for, by key: what the save reads them as.
const BOXES: Readonly<Record<string, { name: string; type?: "date" | "datetime" | "money" }>> = {
  valueCentimes: { name: "value", type: "money" },
  expectedClose: { name: "expectedClose", type: "date" },
  // A win waiting for its agreed start (Pulse): typed on the instance's wall clock, saved as the instant, as Edit does.
  agreedStartAt: { name: "agreedStartAtLocal", type: "datetime" },
  location: { name: "location" },
  vertical: { name: "vertical" },
  companyId: { name: "companyName" },
};

/**
 * Fill in and move (Corwin): a stage move refused for blank required
 * fields opens this popup with the sentence and a box for each field it can
 * ask for; one it cannot (a person or a dropdown of the built-in lists) is a
 * link to the record. Resolves true once the fields saved, so the caller makes
 * the move again; false on Cancel. `company` boxes take a name, found or made
 * as the inline cell does. The opportunity board passes the opportunity's
 * Edit action, the leads' boards and stage bar `fillLeadFieldsAction`.
 */
export function useRequiredFill(object: "lead" | "deal"): [ReactNode, (ask: FillAsk) => Promise<boolean>] {
  const [request, setRequest] = useState<{ ask: FillAsk; resolve: (saved: boolean) => void } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toastWords = useTranslations("common.toast");
  const fail = useToastError();
  const [pending, start] = useTransition();
  const open = useCallback(
    (ask: FillAsk) =>
      new Promise<boolean>((resolve) => {
        setError(null);
        setRequest((previous) => {
          previous?.resolve(false);
          return { ask, resolve };
        });
      }),
    [],
  );
  const settle = (saved: boolean) => {
    request?.resolve(saved);
    setRequest(null);
  };

  const missing = request?.ask.missing ?? [];
  // A company on an opportunity is picked from a list, which this popup does not hold.
  const boxable = (m: MissingField) => m.custom || (Boolean(BOXES[m.key]) && !(object === "deal" && m.key === "companyId"));
  const custom: CustomField[] = missing
    .filter((m) => m.custom)
    .map((m, i) => ({
      id: m.key,
      entity: object,
      key: m.key,
      label: m.label,
      type: m.type as CustomFieldType,
      options: m.options ?? [],
      target: m.target,
      currencies: m.currencies,
      inList: false,
      position: i,
      archived: false,
    }));
  const elsewhere = missing.filter((m) => !boxable(m));

  const submit = (form: FormData) =>
    start(async () => {
      const localStart = form.get("agreedStartAtLocal");
      if (typeof localStart === "string") {
        form.delete("agreedStartAtLocal");
        form.set("agreedStartAt", localStart ? dateTimeLocalToIso(localStart, zoneOffsetForWallClock(localStart)) : "");
      }
      let result: Awaited<ReturnType<NonNullable<typeof request>["ask"]["save"]>> | undefined;
      try {
        result = await request?.ask.save(form);
      } catch (error) {
        fail(toastWords("failed"), error);
        return;
      }
      if (result && result.error) setError(result.error);
      else settle(true);
    });

  const dialog = (
    <Dialog open={!!request} onClose={() => settle(false)}>
      <DialogContent>
        <DialogTitle>Fill in to move</DialogTitle>
        <DialogDescription className="fx-dialog-message">{request?.ask.sentence}</DialogDescription>
        <form action={submit} className="mt-4 space-y-3">
          {missing
            .filter((m) => !m.custom && boxable(m))
            .map((m, i) => {
              const box = BOXES[m.key]!;
              return (
                <Field key={m.key} label={m.label}>
                  {box.type === "date" ? (
                    <DateField name={box.name} required />
                  ) : box.type === "datetime" ? (
                    <DateTimeField name={box.name} required />
                  ) : (
                    <Input
                      name={box.name}
                      required
                      inputMode={box.type === "money" ? "decimal" : undefined}
                      placeholder={box.type === "money" ? "150 000" : undefined}
                      data-autofocus={i === 0 ? "" : undefined}
                    />
                  )}
                </Field>
              );
            })}
          <CustomFieldInputs fields={custom} required={custom.map((f) => f.key)} />
          {elsewhere.length > 0 && request ? (
            <p className="text-xs text-muted-foreground">
              {`${elsewhere.map((m) => m.label).join(", ")}: `}
              <Link href={request.ask.href} className="font-medium text-accent-700 hover:underline">
                fill in on the record
              </Link>
              .
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="fx-error">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <button type="button" className={buttonClass()} onClick={() => settle(false)}>
              Cancel
            </button>
            {elsewhere.length < missing.length ? (
              <button type="submit" className={buttonClass({ variant: "primary" })} disabled={pending}>
                {pending ? "Saving…" : "Save and move"}
              </button>
            ) : null}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
  return [dialog, open];
}
