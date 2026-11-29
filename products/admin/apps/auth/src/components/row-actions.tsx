"use client";

import type { ActionState } from "@codefox/shared/http/action";
import { RowActions } from "@brand/react/RowActions";
import { toast } from "@brand/react/Toaster";
import { ActionForm } from "@/components/action-form";
import { appMessageForDisplay } from "@/components/app-mark";

/**
 * One entry in a console row's ⋯ menu: a form-shaped server action (the same
 * `(state, form)` every `ActionForm` in this console posts to) and the fields
 * its hidden inputs used to carry.
 */
export type ConsoleRowAction = {
  label: string;
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  fields: Record<string, string>;
  /** `ActionForm`'s shape: a headline, a blank line, the consequence. */
  confirm?: string;
  tone?: "danger";
  hidden?: boolean;
};

/**
 * The suite's `RowActions` for this console's server-rendered tables, which
 * cannot hand it a closure: each entry is posted as a `FormData` from here.
 * A refusal comes back as the row's error toast and a notice as a plain one,
 * both through `appMessageForDisplay`, as `ActionForm` shows them.
 */
export function ConsoleRowActions({ label, actions }: { label: string; actions: ConsoleRowAction[] }) {
  return (
    <>
    {/* Keep streamed forms outside noscript: its contents are text when scripts
        run, so React cannot resolve a streamed placeholder inside it. */}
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
          </ActionForm>
        ))}
    </div>
    <div className="admin-row-menu"><RowActions
      label={label}
      actions={actions.map(({ action, fields, confirm, ...entry }) => {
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
    </>
  );
}
