"use client";

import { useTransition } from "react";
import { Button } from "@/packages/brand/react/controls";
import { Alert } from "@/packages/brand/react/Notice";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { isRedirect } from "@/packages/brand/react/toast-store";
import { AppAction } from "@/packages/brand/react/OtherApp";
import { madeInApp } from "@/packages/brand/react/made-in-app";

type SetLeads = (when: "every" | "asked") => Promise<{ error?: string }>;

function useSetLeads(setLeads: SetLeads) {
  const [pending, startTransition] = useTransition();
  const choose = (when: "every" | "asked") => startTransition(async () => {
    try {
      const result = await setLeads(when);
      if (result.error) return void toastError("Not saved", result.error);
      toast(when === "every" ? "Each new response now becomes a lead" : "Responses become leads only when you ask", {
        tone: "success",
        description: when === "every" ? "The sales team is told as each one arrives." : "Open a response and press Make a lead.",
      });
    } catch (err) {
      if (isRedirect(err)) throw err;
      toastError("Not saved", err);
    }
  });
  return { pending, choose };
}

/** Said where a person publishes a form or reads its responses, until they choose: its responses can become leads by themselves. */
export function LeadsOffer({ setLeads }: { setLeads: SetLeads }) {
  const { pending, choose } = useSetLeads(setLeads);
  return (
    <Alert
      tone="info"
      live="off"
      title="Responses to this form can become leads in Customers by themselves"
      action={
        <span className="flex flex-wrap gap-2">
          <AppAction app="fennec" size="sm" variant="primary" disabled={pending} onClick={() => choose("every")}>Make every response a lead</AppAction>
          <Button type="button" size="sm" disabled={pending} onClick={() => choose("asked")}>Only when I ask</Button>
        </span>
      }
    >
      It asks how to reach the person. The sales team is told as each new one arrives.
    </Alert>
  );
}

/** One button that turns it on, for a place that already says what it does. */
export function EveryResponseALead({ setLeads }: { setLeads: SetLeads }) {
  const { pending, choose } = useSetLeads(setLeads);
  return <AppAction app="fennec" size="sm" disabled={pending} onClick={() => choose("every")}>Make every response a lead</AppAction>;
}

/** The response page's button: this person, with everything they wrote, as a lead in Fennec. `href` finds that lead there. */
export function MakeLead({ makeLead, name, href }: { makeLead: () => Promise<{ already?: boolean; error?: string }>; name?: string; href: string | null }) {
  const [pending, startTransition] = useTransition();
  function press() {
    startTransition(async () => {
      try {
        const result = await makeLead();
        if (result.error) return void toastError("Not a lead yet", result.error);
        madeInApp({ app: "fennec", says: result.already ? "This is a lead already" : "Lead made", name, href });
      } catch (err) {
        if (isRedirect(err)) throw err;
        toastError("Not a lead yet", err);
      }
    });
  }
  return <AppAction app="fennec" variant="primary" loading={pending} onClick={press}>Make a lead</AppAction>;
}
