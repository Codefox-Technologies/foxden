"use client";

import { useEffect, useRef } from "react";
import { useFormStatus } from "react-dom";
import { useTranslations } from "next-intl";
import { toast } from "@brand/react/toast-store";

/**
 * Closes the dialog a plain `<form action={serverAction}>` sits in once its
 * submission settles, as `closeDialogOnSuccess` does for an `ActionForm`. A
 * form whose action throws never gets here: the settings error page replaces
 * it, as it did when the form sat on the page. Closing says the save landed
 * (FNC-537): `saved` names it, "Saved" by default.
 */
export function CloseOnSave({ saved }: { saved?: string }) {
  const { pending } = useFormStatus();
  const fallback = useTranslations("common.toast")("saved");
  const ref = useRef<HTMLSpanElement>(null);
  const was = useRef(false);
  useEffect(() => {
    if (was.current && !pending) {
      ref.current?.closest("dialog")?.close();
      toast(saved ?? fallback, { tone: "success" });
    }
    was.current = pending;
  }, [pending, saved, fallback]);
  return <span ref={ref} hidden />;
}
