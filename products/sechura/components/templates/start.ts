"use client";

import { attempt } from "@/lib/ui/attempt";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "@/packages/brand/react/Toaster";
import { startTemplateAction, type UsedTemplate } from "@/app/(work)/templates/actions";

export function useLanding() {
  const router = useRouter();
  return (u: UsedTemplate) => {
    const samples = u.samples ? ` with ${u.samples} sample ${u.samples === 1 ? "record" : "records"}` : "";
    const waits = u.waiting.length ? "Its automations wait for your approval in Settings, Changes." : u.sampleNote ?? undefined;
    toast(`${u.name} is ready${samples}.`, {
      tone: "success", description: waits, duration: u.waiting.length ? 10_000 : 6_000,
      ...(u.waiting.length ? { action: { label: "Review", onClick: () => router.push(`/settings/changes#proposal-${u.waiting[0]}`) } } : {}),
    });
    router.push(u.board ? `/b/${u.board}` : "/settings/changes");
  };
}

export type StartState = { status: "idle" } | { status: "busy" } | { status: "in_use"; board: string | null } | { status: "error"; message: string; /** Refused until the person confirms it's them: the message links there. */ reauth: boolean };

/** `in_use` comes back for the caller to offer "Use again". */
export function useStart() {
  const land = useLanding();
  const [state, setState] = useState<StartState>({ status: "idle" });
  async function start(input: { key: string; name: string; samples: boolean; teams?: Record<string, string>; again?: boolean }) {
    setState({ status: "busy" });
    const r = await attempt(startTemplateAction(input));
    if (r.ok && r.data) { land(r.data); return; }
    if (r.details?.code === "in_use") return setState({ status: "in_use", board: (r.details.board as string | null) ?? null });
    setState({ status: "error", message: r.error ?? "That template couldn't be used.", reauth: r.code === "reauth_required" });
  }
  return { state, start, reset: () => setState({ status: "idle" }) };
}
