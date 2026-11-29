"use client";
import type { CSSProperties } from "react";
import type { Theme } from "@codefoxai/pampas-core";

function cssUrl(url: string): string {
  return `url(${JSON.stringify(url)})`;
}

export function themeVars(t: Theme): CSSProperties {
  const vars: Record<string, string> = {};
  if (t.accent !== undefined) vars["--pf-accent"] = t.accent;
  if (t.background !== undefined) vars["--pf-bg"] = t.background;
  if (t.text !== undefined) vars["--pf-text"] = t.text;
  if (t.border !== undefined) vars["--pf-border"] = t.border;
  if (t.radius !== undefined) vars["--pf-radius"] = `${t.radius}px`;
  if (t.fontFamily !== undefined) vars["--pf-font"] = t.fontFamily;
  if (t.onAccent !== undefined) vars["--pf-on-accent"] = t.onAccent;
  if (t.backgroundImage !== undefined) vars["--pf-bg-image"] = cssUrl(t.backgroundImage);
  return vars as CSSProperties;
}
