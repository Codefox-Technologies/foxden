"use client";

import type { Ref } from "react";
import type { ActionMessage } from "@/packages/brand/react/ActionForm";
import { Alert } from "@/packages/brand/react/Notice";

/**
 * `ActionForm`'s message as the library's notice: a refusal is a danger alert
 * that takes the focus (ActionForm focuses it, and keeps what was typed), a
 * saved notice a polite success line.
 */
export function formMessage({ tone, text, ref }: ActionMessage) {
  return (
    <Alert
      ref={ref as Ref<HTMLDivElement>}
      tone={tone === "error" ? "danger" : "success"}
      live={tone === "error" ? "assertive" : "polite"}
    >
      {text}
    </Alert>
  );
}
