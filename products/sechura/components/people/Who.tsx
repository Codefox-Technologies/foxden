import { Bot } from "lucide-react";
import type { ReactNode } from "react";
import { Avatar, Person, type AvatarSize } from "@/packages/brand/react/Avatar";
import type { PickOption } from "@/components/ui/Picker";

/**
 * An agent never wears a person's circle, and its name carries an "Agent" tag, so a screen reader hears it
 * too. No hooks: these render in server and client components alike.
 */

/** `compact`: the mark alone, still named for screen readers. */
export function AgentTag({ compact = false }: { compact?: boolean }) {
  return compact
    ? <span className="sx-agent-tag" data-compact="" title="Agent"><Bot size={12} strokeWidth={2} aria-hidden /><span className="fx-sr-only">(agent)</span></span>
    : <span className="sx-agent-tag" title="An agent: assigned work like a person, acts only through its own key, never signs in"><Bot size={12} strokeWidth={2} aria-hidden />Agent</span>;
}

/** Pass `label` where no name stands beside it. */
export function Face({ name, agent = false, size = "sm", label }: { name: string; agent?: boolean; size?: AvatarSize; label?: string }) {
  return <Avatar name={name} size={size} label={label ? (agent ? `${label} (agent)` : label) : undefined} className={agent ? "sx-agent-face" : undefined} />;
}

export function Who({ name, agent = false, size = "sm", detail, compact = false, children }: {
  name: string; agent?: boolean; size?: AvatarSize; detail?: ReactNode;
  compact?: boolean;
  /** Replaces the printed name (e.g. a link); `name` still picks the face. */
  children?: ReactNode;
}) {
  if (!agent) return <Person name={name} size={size} detail={detail}>{children}</Person>;
  return (
    <span className="fx-person sx-agent-person">
      <Face name={name} agent size={size} />
      <span className="fx-person-text">
        <span className="fx-person-name sx-agent-name">{children ?? name}<AgentTag compact={compact} /></span>
        {detail ? <span className="fx-person-detail">{detail}</span> : null}
      </span>
    </span>
  );
}

export function personOptions(people: readonly { id: string; name: string; kind: string }[]): PickOption[] {
  const opt = (p: { id: string; name: string; kind: string }): PickOption => ({ id: p.id, label: p.name, person: true, ...(p.kind === "agent" ? { agent: true } : {}) });
  return [...people.filter((p) => p.kind !== "agent").map(opt), ...people.filter((p) => p.kind === "agent").map(opt)];
}
