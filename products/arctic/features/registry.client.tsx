"use client";

import dynamic from "next/dynamic";
import { useCallback, useRef, useState } from "react";
import type { MeetingViewExtensionSlots } from "./client";
import type { Meeting } from "@/lib/types";

// These chunks are requested only after `/api/config` explicitly advertises
// Sidecar. A default Arctic install neither renders nor downloads its client.
const SidecarLauncher = dynamic(
  () => import("./sidecar/client/Launcher").then((module) => module.SidecarLauncher),
  { ssr: false },
);
const SidecarPanel = dynamic(
  () => import("./sidecar/client/SidecarPanel").then((module) => module.SidecarPanel),
  { ssr: false },
);
// A capability OF Sidecar, composed here rather than inside the console so that
// its chunk is requested only where BOTH are advertised — and so that removing
// the feature is one import and one branch, not surgery on SidecarPanel.
const BrandMomentPanel = dynamic(
  () =>
    import("./sidecar/brand-moment/client/BrandMomentPanel").then(
      (module) => module.BrandMomentPanel,
    ),
  { ssr: false },
);
// Same pattern as brand-moment: a capability OF Sidecar, composed here so its
// chunk loads only where both are advertised and removal stays one branch.
const AgentAssistNow = dynamic(
  () =>
    import("./sidecar/agent-assist/client/AgentAssistNow").then(
      (module) => module.AgentAssistNow,
    ),
  { ssr: false },
);

interface Options {
  meeting: Meeting | null;
  enabledFeatures: readonly string[];
  signals: Readonly<Record<string, number>>;
}

/** Private-distribution registry. An open Arctic distribution can keep this empty. */
export function useMeetingViewExtensions({
  meeting,
  enabledFeatures,
  signals,
}: Options): MeetingViewExtensionSlots {
  // The distribution registry owns only generic disclosure placement/state;
  // the lazily loaded feature owns its launcher and panel implementation.
  const [openMeetingId, setOpenMeetingId] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const enabled = enabledFeatures.includes("sidecar");
  const open = enabled && meeting !== null && openMeetingId === meeting.id;

  const close = useCallback(() => {
    setOpenMeetingId(null);
    requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true }));
  }, []);

  if (!enabled || !meeting) return {};

  return {
    headerActions: (
      <SidecarLauncher
        key="sidecar-launcher"
        open={open}
        onToggle={() => setOpenMeetingId(open ? null : meeting.id)}
        triggerRef={triggerRef}
      />
    ),
    panels: open ? (
      <SidecarPanel
        key={`sidecar-panel:${meeting.id}`}
        meeting={meeting}
        refreshSignal={signals.sidecar ?? 0}
        onClose={close}
        // INTO the console, not beside it. Sidecar is a Modal below 1920px, so a
        // sibling here would render under its backdrop and outside its focus
        // trap. Sidecar takes a generic node and never learns what this is.
        extra={
          enabledFeatures.includes("brand-moment") ? (
            <BrandMomentPanel key={`brand-moment:${meeting.id}`} meeting={meeting} />
          ) : undefined
        }
        assistSlot={
          enabledFeatures.includes("agent-assist") ? (
            <AgentAssistNow
              key={`agent-assist:${meeting.id}`}
              meetingId={meeting.id}
              refreshSignal={signals.sidecar ?? 0}
              meetingStatus={meeting.status}
              transcriptStarted={meeting.transcript.length > 0}
            />
          ) : undefined
        }
      />
    ) : undefined,
  };
}
