"use client";
import { useEffect, useState } from "react";

/** What `GET /api/config` reports about how this install is wired. */
export interface AppConfig {
  botName: string;
  provider: "selfhosted" | "simulated";
  bot: boolean;
  ai: boolean;
  /** Whether Codefox Admin's gateway would serve the notes now (connected is not enough). Missing: unknown. */
  aiReady?: boolean;
  aiProvider?: "admin" | "none";
  /** Codefox Admin → Usage while Admin is connected; null otherwise. */
  adminUsageUrl?: string | null;
  /** Codefox Admin → Workspace setup while Admin is connected; null otherwise. */
  adminSetupUrl?: string | null;
  db: boolean;
  /** Whether this install can file a bug report into Pulse. */
  bugReports?: boolean;
  /** Fennec's origin while the CRM bridge is wired; null or missing otherwise. */
  fennecOrigin?: string | null;
  /** Whether the CRM also receives meetings not shared with the org. */
  crmScoped?: boolean;
  /** Distribution features the server explicitly made available. Missing is disabled. */
  features?: string[];
}

export const AI_PROVIDER_LABEL: Record<NonNullable<AppConfig["aiProvider"]>, string> = {
  admin: "Codefox Admin",
  none: "Not connected",
};

export const PROVIDER_LABEL: Record<AppConfig["provider"], string> = {
  selfhosted: "Self-hosted",
  simulated: "Demo mode",
};

/** Fetch the install's config once per mount. `null` while in flight or on failure. */
export function useAppConfig(): AppConfig | null {
  const [cfg, setCfg] = useState<AppConfig | null>(null);
  useEffect(() => {
    let live = true;
    fetch("/api/config")
      .then((r) => r.json())
      .then((c) => {
        if (live) setCfg(c);
      })
      .catch(() => {
        if (live) setCfg(null);
      });
    return () => {
      live = false;
    };
  }, []);
  return cfg;
}
