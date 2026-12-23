import { CalendarSync, ListTodo, Mail, Phone, PhoneMissed, Reply, Rocket, Sprout, type LucideIcon } from "lucide-react";
import { cx } from "@/components/ui";
import type { Hue } from "@/common/tones";
import type { Task } from "@/modules/tasks/service";

type TaskKindKey = "missedCall" | "call" | "email" | "first_response" | "rebook" | "kickoff" | "nurture" | "followUp";

const ICONS: Record<TaskKindKey, LucideIcon> = {
  missedCall: PhoneMissed,
  call: Phone,
  email: Mail,
  first_response: Reply,
  rebook: CalendarSync,
  kickoff: Rocket,
  nurture: Sprout,
  followUp: ListTodo,
};

const HUES: Record<TaskKindKey, Hue> = {
  missedCall: "red",
  call: "blue",
  email: "purple",
  first_response: "teal",
  rebook: "pink",
  kickoff: "green",
  nurture: "orange",
  followUp: "gray",
};

export function taskKind(task: Pick<Task, "callId" | "kind" | "slaKind">): TaskKindKey {
  if (task.callId) return "missedCall";
  if (task.kind === "call" || task.kind === "email") return task.kind;
  if (task.slaKind === "first_response" || task.slaKind === "rebook" || task.slaKind === "kickoff" || task.slaKind === "nurture") return task.slaKind;
  return "followUp";
}

export function TaskKindIcon({ kind, label, size = "md" }: { kind: TaskKindKey; label: string; size?: "md" | "xl" }) {
  const Icon = ICONS[kind];
  return (
    <span
      // No `title`: a list row lifts anything titled above its link (globals.css), leaving a dead spot on the
      // row. `data-company-mark` gives the header's face slot its size and ring (record.module.css).
      data-company-mark={size === "xl" ? "" : undefined}
      className={cx(
        "inline-grid shrink-0 place-items-center border tag",
        `tag-${HUES[kind]}`,
        size === "xl" ? "" : "size-8 rounded-lg",
      )}
    >
      <Icon size={size === "xl" ? 36 : 16} aria-hidden />
      <span className="sr-only">{label}</span>
    </span>
  );
}
