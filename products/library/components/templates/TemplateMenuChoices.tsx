"use client";

import { useTransition } from "react";
import { MenuItem } from "@/packages/brand/react/Popover";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import type { TemplateScope } from "@/lib/db/schema";
import { setTemplateScopeAction } from "./actions";
import { TemplateIcon } from "./TemplateIcon";
import { templateChoices } from "./words";

/** The menu items TemplateMenuItem draws: each a change of mark the person may make, after a rule under Rename, Duplicate and Move. */
export function TemplateMenuChoices({ pageId, scope, admin }: { pageId: string; scope: TemplateScope | null; admin: boolean }) {
  const [, start] = useTransition();
  const choices = templateChoices(scope, admin);
  if (!choices.length) return null;
  const choose = (to: TemplateScope | null) =>
    start(async () => {
      try {
        const result = await setTemplateScopeAction(pageId, to);
        if (result.error) toastError("The template was not changed", new Error(result.error));
        else if (result.notice) toast(result.notice, { tone: "success" });
      } catch (error) {
        toastError("The template was not changed", error);
      }
    });
  return (
    <>
      <div role="separator" className="fx-menu-sep" />
      {choices.map((c) => (
        <MenuItem key={c.to ?? "none"} onSelect={() => choose(c.to)}>
          <span className="fx-menu-icon">
            <TemplateIcon />
          </span>
          {c.label}
        </MenuItem>
      ))}
    </>
  );
}
