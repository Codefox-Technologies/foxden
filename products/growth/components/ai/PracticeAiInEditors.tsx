"use client";

import { createContext, useContext, type ReactNode } from "react";

/**
 * The editors are client parts and the line reads the server's environment, so the signed-in layout
 * draws it once and hands it down here. With a real gateway, or with AI off, it is nothing.
 */
const Line = createContext<ReactNode>(null);

export function PracticeAiInEditors({ note, children }: { note: ReactNode; children: ReactNode }) {
  return <Line.Provider value={note}>{children}</Line.Provider>;
}

export function PracticeAiLine() {
  return <>{useContext(Line)}</>;
}
