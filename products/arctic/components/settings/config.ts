"use client";
import { useEffect, useState } from "react";
import type { SuiteBellSource } from "@brand/react/SuiteBell";

/** What `GET /api/config` reports about how this install is wired. */
export interface AppConfig {
  botName: string;
  provider: "selfhosted" | "simulated";
  bot: boolean;
  ai: boolean;
  /** Whether Codefox Admin's gateway would serve the notes now (connected is not enough). Missing: unknown. */
  aiReady?: boolean;
  db: boolean;
  /** Whether this install can file a bug report into Pulse. */
  bugReports?: boolean;
  /** Where the bell reads: Admin's suite inbox while connected, else Arctic's own routes. */
  inboxSource?: SuiteBellSource;
  /** Fennec's origin while the CRM bridge is wired; null or missing otherwise. */
  fennecOrigin?: string | null;
  /** Whether the CRM also receives meetings not shared with the org. */
  crmScoped?: boolean;
  /** Whether Fennec can be asked who the people from outside are (lib/fennec-people.ts). Missing is no. */
  fennecPeople?: boolean;
  /** Whether Library is paired, so a meeting can say where its notes were filed (lib/library-filed.ts). Missing is no. */
  libraryFiling?: boolean;
  /** Whether this install offers Arabic transcripts. */
  arabic?: boolean;
}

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
