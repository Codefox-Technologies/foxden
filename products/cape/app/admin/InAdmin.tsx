"use client";
import { createContext, useContext, type ReactNode } from "react";
import { SETTINGS_IN_PRODUCT } from "@codefox/shared/access";
import type { CapeInAdmin } from "@/lib/config/in-admin";

const InAdmin = createContext<CapeInAdmin>({ ...SETTINGS_IN_PRODUCT, setup: null });

/** Hands the settings frame what Codefox Admin holds for this Cape (the layout reads it on the server). */
export function InAdminProvider({ value, children }: { value: CapeInAdmin; children: ReactNode }) {
  return <InAdmin.Provider value={value}>{children}</InAdmin.Provider>;
}

/** What Codefox Admin holds for this Cape: null for a page Cape keeps. */
export function useInAdmin(): CapeInAdmin {
  return useContext(InAdmin);
}

/**
 * Where the server's settings for Cape are changed: Codefox Admin's Server › Products › Cape, while Admin is connected
 * (FL-25: its page sets these keys and restarts Cape). Null for a Cape running alone, whose settings are the CLI's.
 */
export function useServerSettings(): string | null {
  const { setup } = useInAdmin();
  return setup ? new URL("/products/cape", setup).href : null;
}
export function ServerSettingsLink({ href }: { href: string }) {
  return <a href={href} target="_blank" rel="noreferrer">Server › Products › Cape</a>;
}
