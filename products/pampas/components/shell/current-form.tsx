"use client";

import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from "react";
import type { FormFrame } from "@/lib/forms/admin";

/*
 * The rail and the top bar belong to the (admin) layout, which a navigation between forms never re-renders,
 * so the form's own layout hands its frame up through this context.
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
