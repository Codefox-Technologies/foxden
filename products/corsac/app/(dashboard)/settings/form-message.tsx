"use client";

import type { Ref } from "react";
import type { ActionMessage } from "@/packages/brand/react/ActionForm";
import { Alert } from "@/packages/brand/react/Notice";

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
