"use client";

import { useActionState, useStatusToast } from "@/components/toasts";
import { useTranslations } from "next-intl";
import { Sparkles } from "lucide-react";
import { buttonClass } from "@brand/react/controls";

export interface EnrichState {
  status?: "ok" | "empty" | "error";
  message?: string;
}

/**
 * "Enrich with Lusha" — fills blank fields from Lusha's database. Rendered on
 * the contact, lead and company detail pages, only when Lusha is configured;
 * it costs credits, so it is a deliberate click. The page binds the record's
 * own server action (`enrichContactAction` / `enrichCompanyAction`), which is
 * the only thing the contact and company copies of this button differed in.
 */
export function EnrichButton({
  action,
}: {
  action: (state: EnrichState, formData: FormData) => Promise<EnrichState>;
}) {
  const [state, formAction, pending] = useActionState<EnrichState, FormData>(action, {});
  const tt = useTranslations("common.toast");
  useStatusToast(state, tt("enrichFailed"));

  return (
    <form action={formAction} className="flex flex-col items-end gap-1">
      <button
        type="submit"
        disabled={pending}
        className={buttonClass()}
      >
        <Sparkles className="h-4 w-4 text-[var(--fx-accent)]" />
        {pending ? "Enriching…" : "Enrich with Lusha"}
      </button>
    </form>
  );
}
