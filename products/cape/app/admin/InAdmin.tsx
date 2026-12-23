"use client";
import { createContext, useContext, type ReactNode } from "react";
import { SETTINGS_IN_PRODUCT } from "@codefox/shared/access";
import type { CapeInAdmin } from "@/lib/config/in-admin";

const InAdmin = createContext<CapeInAdmin>({ ...SETTINGS_IN_PRODUCT, setup: null });

export { CUSTOMERS, PHONE } from "@/lib/place-names";

export function InAdminProvider({ value, children }: { value: CapeInAdmin; children: ReactNode }) {
  return <InAdmin.Provider value={value}>{children}</InAdmin.Provider>;
}

/** What Foxden Admin holds for this Cape: null for a page Cape keeps. */
export function useInAdmin(): CapeInAdmin {
  return useContext(InAdmin);
}

export function useServerSettings(): string | null {
  const { setup } = useInAdmin();
  return setup ? new URL("/products/cape", setup).href : null;
}
export function ServerSettingsLink({ href }: { href: string }) {
  return <a href={href} target="_blank" rel="noreferrer">Server › Products › Cape</a>;
}
