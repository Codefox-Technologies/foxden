"use client";

import type { TextareaHTMLAttributes } from "react";
import { isSubmitChord } from "@/packages/brand/react/submit-chord";

/**
 * `submitter` names the button the chord presses (its `value`) where a form has several; otherwise the form's
 * default.
 */
export function ChordTextarea({ submitter, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement> & { submitter?: string }) {
  return (
    <textarea {...props} onKeyDown={(e) => {
      const form = e.currentTarget.form;
      if (!isSubmitChord(e) || !form) return;
      e.preventDefault();
      const button = submitter ? form.querySelector<HTMLButtonElement>(`button[type="submit"][value="${submitter}"]`) : null;
      form.requestSubmit(button ?? undefined);
    }} />
  );
}
