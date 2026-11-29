"use client";

import { useState, useTransition } from "react";
import { Select } from "@/packages/brand/react/controls";
import { SettingsRow } from "@/packages/brand/react/Frame";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { isRedirect } from "@/packages/brand/react/toast-store";

type CaptchaMode = "off" | "always" | "on_signal";
type SetMode = (mode: CaptchaMode) => Promise<{ error?: string }>;

const MODES: { value: CaptchaMode; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "always", label: "Every submission" },
  { value: "on_signal", label: "When something looks off" },
];

/** When a respondent must pass a captcha: a settings row whose choice applies at once. */
export function SpamProtectionCard({
  captchaConfigured,
  initialMode,
  setMode,
}: {
  captchaConfigured: boolean;
  initialMode: CaptchaMode;
  setMode: SetMode;
}) {
  const [mode, setModeState] = useState(initialMode);
  const [pending, startTransition] = useTransition();

  function save(next: CaptchaMode) {
    const previous = mode;
    setModeState(next);
    startTransition(async () => {
      try {
        const result = await setMode(next);
        if (result.error) {
          setModeState(previous);
          toastError("Captcha mode not saved. It is back as it was.", result.error);
          return;
        }
        toast("Captcha mode saved", { tone: "success" });
      } catch (err) {
        if (isRedirect(err)) throw err;
        setModeState(previous);
        toastError("Captcha mode not saved. It is back as it was.", err);
      }
    });
  }

  if (!captchaConfigured) {
    // Share is open to members: the operator's variables are not named here.
    return (
      <SettingsRow
        label="Captcha"
        hint="No captcha keys are set yet. A manager adds a provider's keys once, in Settings under Captcha, and every form can then ask for one."
      />
    );
  }
  return (
    <SettingsRow
      id="captcha-mode"
      label="Captcha"
      hint="Ask respondents to pass a captcha on every submission, or only when something looks off: a spam signal, a quota breach or a burst of submissions."
      control={
        <Select value={mode} disabled={pending} onChange={(event) => save(event.target.value as CaptchaMode)}>
          {MODES.map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </Select>
      }
    />
  );
}
