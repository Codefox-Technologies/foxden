"use client";

import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from "react";
import type { FormFrame } from "@/lib/forms/admin";

/*
 * The form in front of you, for the shell. The rail and the top bar belong to
 * the (admin) layout, which a navigation between forms never re-renders, so
 * the form's own layout (forms/[id]/layout.tsx) hands its frame up through
 * this context. The rail's form rows need only the id in the URL; the name,
 * the count and the version arrive with the form's layout.
 */
type Slot = { form: FormFrame | null; setForm: (form: FormFrame | null) => void };

const CurrentFormContext = createContext<Slot>({ form: null, setForm: () => {} });

export function CurrentFormProvider({ children }: { children: ReactNode }) {
  const [form, setForm] = useState<FormFrame | null>(null);
  return <CurrentFormContext.Provider value={{ form, setForm }}>{children}</CurrentFormContext.Provider>;
}

export const useCurrentForm = () => useContext(CurrentFormContext).form;

/** Rendered by the form's layout: says which form this is, and takes it back when the form's screens are left. */
export function CurrentForm({ form }: { form: FormFrame }) {
  const { setForm } = useContext(CurrentFormContext);
  useLayoutEffect(() => {
    setForm(form);
    return () => setForm(null);
  }, [form, setForm]);
  return null;
}
