import type { ComponentProps, ReactNode } from "react";
import { Chip } from "@/packages/brand/react/controls";
import { AlertIcon, CheckCircleIcon, ClockIcon, DotIcon, InfoIcon } from "@/components/icons";

/**
 * A state of Library's, in the tone den canon v9 gives it (§6, §7.3), always with its word and its icon so
 * the colour never carries it alone: `success` (emerald) done and well, `attention` (amber, gold) needs
 * doing, `danger` (ruby) something to act on or that ended badly, `info` (cerulean) a fact worth noticing,
 * `quiet` (the panel) a plain state. The accent is never a state: it is the selection.
 */
export type State = "success" | "attention" | "danger" | "info" | "quiet";

const LOOK: Record<State, { tone: ComponentProps<typeof Chip>["tone"]; className?: string; icon: ReactNode }> = {
  // The den library's tone words (packages/brand/react/vocabulary.ts); the classes they write are the ones these drew.
  success: { tone: "success", icon: <CheckCircleIcon /> },
  attention: { tone: "warning", icon: <ClockIcon /> },
  danger: { tone: "danger", icon: <AlertIcon /> },
  info: { tone: "info", icon: <InfoIcon /> },
  quiet: { tone: "quiet", icon: <DotIcon /> },
};

export function StateChip({ state, icon, children, className, ...rest }: Omit<ComponentProps<"span">, "children"> & { state: State; icon?: ReactNode; children: ReactNode }) {
  const look = LOOK[state];
  return (
    <Chip tone={look.tone} className={["lib-state", look.className, className].filter(Boolean).join(" ")} {...rest}>
      {icon ?? look.icon}
      {children}
    </Chip>
  );
}
