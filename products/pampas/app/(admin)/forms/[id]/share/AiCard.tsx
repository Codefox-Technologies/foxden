"use client";

import { useState, useTransition } from "react";
import { Switch } from "@/packages/brand/react/Choice";
import { SettingsRow } from "@/packages/brand/react/Frame";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { isRedirect } from "@/packages/brand/react/toast-store";

type SetEnabled = (enabled: boolean) => Promise<{ error?: string }>;

/** Whether AI features may read this form's answers: a switch that applies at once. */
export function AiCard({
  configured,
  initialEnabled,
  passwordDefault = false,
  setEnabled,
}: {
  configured: boolean;
  initialEnabled: boolean;
  /** Off only because the form is password-protected and nobody has chosen: the row says so. */
  passwordDefault?: boolean;
  setEnabled: SetEnabled;
}) {
  const [enabled, setEnabledState] = useState(initialEnabled);
  const [chosen, setChosen] = useState(!passwordDefault);
  const [pending, startTransition] = useTransition();

  function save(next: boolean) {
    setEnabledState(next);
    startTransition(async () => {
      try {
        const result = await setEnabled(next);
        if (result.error) {
          setEnabledState(!next);
          toastError("AI setting not saved. It is back as it was.", result.error);
          return;
        }
        setChosen(true);
        toast(next ? "AI features on" : "AI features off", { tone: "success" });
      } catch (err) {
        if (isRedirect(err)) throw err;
        setEnabledState(!next);
        toastError("AI setting not saved. It is back as it was.", err);
      }
    });
  }

  if (!configured) {
    // Share is open to members: the operator's variables are named on Settings, not here.
    return <SettingsRow label="AI features" hint="AI isn't set up on this instance. Whoever runs it can connect it." />;
  }
  return (
    <SettingsRow
      id="ai-enabled"
      label="Allow AI features"
      hint={chosen
        ? "Choose whether AI features can process this form's answers."
        : "Off because this form is password-protected. Turn it on to let AI features process its answers."}
      control={<Switch checked={enabled} disabled={pending} onCheckedChange={save} />}
    />
  );
}
