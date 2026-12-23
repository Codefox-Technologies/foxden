"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import { DEFAULT_LEAD_NOUN, renameRecords, type RecordNouns } from "@/modules/leads/noun";

/**
 * This instance's words for a lead, an opportunity and a partner, for copy written in the code rather than
 * the message catalogue. Outside the CRM's layout (a test, the portal) the default words return every
 * string unchanged.
 */
const Nouns = createContext<RecordNouns>({ leadNoun: DEFAULT_LEAD_NOUN });

export function RecordWordsProvider({ nouns, children }: { nouns: RecordNouns; children: ReactNode }) {
  return <Nouns.Provider value={nouns}>{children}</Nouns.Provider>;
}

export function useRecordWords(): (text: string) => string {
  const nouns = useContext(Nouns);
  return useMemo(() => (text: string) => renameRecords(text, nouns), [nouns]);
}
