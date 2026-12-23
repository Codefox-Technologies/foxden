"use client";

import type { WeekStart } from "@/lib/calendar-week";
import type { FormData } from "@/lib/ui/view-data";
import { FormView } from "@/components/views/form/FormView";
import { WeekStartProvider } from "@/components/ui/WeekStart";
import { errorMessage } from "@/packages/brand/react/toast-store";
import { submitPublicFormAction } from "./actions";

const OUT_OF_DATE = { outdated: "This page is out of date after an update. Copy what you wrote, reload the page and send it again." };

/**
 * A send that never got through is a refusal the form shows, every answer kept. Not `attempt`: it reloads a
 * page older than the last deploy, and the answers with it.
 */
export function PublicFormClient({ token, form, weekStart, embed = false }: { token: string; form: FormData; weekStart: WeekStart; embed?: boolean }) {
  return (
    <WeekStartProvider value={weekStart}>
      <FormView form={form} submit={(input) => submitPublicFormAction(token, input).catch((e: unknown) => ({ error: errorMessage(e, OUT_OF_DATE) }))} embedded={embed} />
    </WeekStartProvider>
  );
}
