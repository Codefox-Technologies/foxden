"use client";

import { useSyncExternalStore, type ComponentProps } from "react";
import { cx } from "./cx";
import { isMac } from "./keys";
import { useLocale } from "./locale";
import type { KeysMessages } from "./messages/keys";

const subscribe = () => () => {};
const serverMac = () => false;
const names = (m: KeysMessages): Record<string, string> => ({ mod: m.controlName, ctrl: m.controlName, meta: m.commandName, alt: m.altName, shift: m.shiftName, enter: m.enterName, escape: m.escapeName, esc: m.escapeName, space: m.spaceName, arrowup: m.upArrowName, arrowdown: m.downArrowName, arrowleft: m.leftArrowName, arrowright: m.rightArrowName });
const marks = (m: KeysMessages): Record<string, string> => ({ enter: "↵", escape: m.esc, esc: m.esc, space: m.space, arrowup: "↑", arrowdown: "↓", arrowleft: "←", arrowright: "→" });

/** The server and first hydration render both use Control; the mounted label follows the device. */
export function Kbd({ keys, children, className, "aria-label": label, ...props }: ComponentProps<"kbd"> & {
  /** Key names rendered as separate caps; mod follows the device, and omission renders children directly. */
  keys?: readonly string[]
}) {
  const mac = useSyncExternalStore(subscribe, isMac, serverMac);
  const m = useLocale().messages.keys;
  const said = names(m), drawn = marks(m);
  const spoken = keys?.map((key) => key.toLowerCase() === "mod" ? mac ? m.commandName : m.controlName : said[key.toLowerCase()] ?? key.toUpperCase());
  const caps = keys?.map((key) => {
    const lower = key.toLowerCase();
    if (lower === "mod") return mac ? "⌘" : m.ctrl;
    if (lower === "shift") return mac ? "⇧" : m.shift;
    if (lower === "alt") return mac ? "⌥" : m.alt;
    if (lower === "meta") return "⌘";
    if (lower === "ctrl") return m.ctrl;
    return drawn[lower] ?? key.toUpperCase();
  });
  if (!caps) return <kbd className={cx("fx-kbd", className)} aria-label={label} {...props}>{children}</kbd>;
  return <span role="group" className={className} aria-label={label ?? spoken?.join(" ")} {...props}>{caps.map((mark, index) => <kbd key={index} className="fx-kbd" aria-hidden="true">{mark}</kbd>)}</span>;
}
