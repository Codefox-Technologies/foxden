"use client";

import type { ActionState } from "@codefox/shared/http/action";
import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@brand/react/Dialog";
import { RowActions } from "@brand/react/RowActions";
import { toast } from "@brand/react/Toaster";
import { ActionForm, savedThenClose } from "@/components/action-form";
import { appMessageForDisplay } from "@/components/app-mark";
import { Field, Input } from "@/components/ui";

export type ConsoleRowAction = {
  label: string;
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  fields: Record<string, string>;
  /** A headline, a blank line, the consequence. */
  confirm?: string;
  tone?: "danger";
  hidden?: boolean;
  ask?: { title: string; description: string; name: string; label: string; max: number };
};

/**
 * Server-rendered tables cannot hand `RowActions` a closure, so each entry is posted as a `FormData` from
 * here.
 */
export function ConsoleRowActions({ label, actions }: { label: string; actions: ConsoleRowAction[] }) {
  const [asking, setAsking] = useState<ConsoleRowAction | null>(null);
  return (
    <>
    {/*
     * Keep streamed forms outside noscript: its contents are text when scripts run, so React cannot resolve a
     * streamed placeholder inside it.
     */}
    <noscript><style>{`.admin-row-fallback { display: block; } .admin-row-menu { display: none; }`}</style></noscript>
    <div className="admin-row-fallback">
      {actions
        .filter((entry) => !entry.hidden)
        .map((entry) => (
          <ActionForm
            key={entry.label}
            action={entry.action}
            submitLabel={entry.label}
            tone={entry.tone ?? "default"}
            size="sm"
            confirm={entry.confirm}
            plainConfirm
            className="mt-1 text-left"
          >
            {Object.entries(entry.fields).map(([name, value]) => (
              <input key={name} type="hidden" name={name} value={value} />
            ))}
            {entry.ask && <NumberAsked ask={entry.ask} />}
          </ActionForm>
        ))}
    </div>
    <div className="admin-row-menu"><RowActions
      label={label}
      actions={actions.map((whole) => {
        const { action, fields, confirm, ask, ...entry } = whole;
        if (ask) return { ...entry, run: () => setAsking(whole) };
        const [title, ...rest] = (confirm ?? "").split("\n\n");
        return {
          ...entry,
          confirm: confirm
            ? { title: title ?? "", message: rest.join("\n\n"), confirmLabel: entry.label, tone: entry.tone ?? "primary" }
            : undefined,
          run: async () => {
            const form = new FormData();
            for (const [name, value] of Object.entries(fields)) form.set(name, value);
            const result = await action({}, form);
            if (result.error) return { error: appMessageForDisplay(result.error) };
            if (result.notice) toast(appMessageForDisplay(result.notice));
            return result;
          },
        };
      })}
    /></div>
    {asking?.ask && <AskDialog entry={asking} ask={asking.ask} close={() => setAsking(null)} />}
    </>
  );
}

function AskDialog({ entry, ask, close }: { entry: ConsoleRowAction; ask: NonNullable<ConsoleRowAction["ask"]>; close: () => void }) {
  const [save] = useState(() => savedThenClose(entry.action, close));
  return (
    <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent closeLabel="Close" className="whitespace-normal">
        <DialogTitle className="wrap-anywhere">{ask.title}</DialogTitle>
        <DialogDescription>{ask.description}</DialogDescription>
        <ActionForm action={save} submitLabel={entry.label} tone="primary" className="mt-4">
          {Object.entries(entry.fields).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          <NumberAsked ask={ask} />
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

function NumberAsked({ ask }: { ask: NonNullable<ConsoleRowAction["ask"]> }) {
  return (
    <Field label={ask.label}>
      <Input name={ask.name} type="number" inputMode="numeric" min={1} max={ask.max} step={1} required autoComplete="off" />
    </Field>
  );
}
