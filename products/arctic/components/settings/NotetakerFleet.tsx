"use client";
import { useEffect, useState } from "react";
import { Server } from "lucide-react";
import { Chip } from "@brand/react/controls";
import { SkeletonCard } from "@brand/react/Skeleton";
import { SettingsGroup, SettingsRow } from "@brand/react/Frame";
import { Icon } from "@brand/react/icons";

interface FleetInstance {
  reachable: boolean;
  healthy: boolean;
  connecting: boolean;
  free: number;
  capacity: number;
}
type FleetStatus =
  | { provider: "simulated" }
  | {
      provider: "selfhosted";
      configured: boolean;
      instances: FleetInstance[];
      totals: { instances: number; reachable: number; freeSlots: number; capacity: number };
      server?: {
        summary: string;
        advice: string | null;
        reason: string;
        basis: string;
        tone: "success" | "warning";
        /** Null from an older bot. */
        now?: { sentence: string } | null;
      };
    };

function instanceLabel(i: FleetInstance): { text: string; tone: "success" | "warning" | "danger" } {
  if (!i.reachable) return { text: "Unreachable", tone: "danger" };
  if (!i.healthy) return { text: "Unhealthy", tone: "danger" };
  if (i.connecting) return { text: "Signing in", tone: "warning" };
  if (i.free === 0) return { text: "In a meeting", tone: "warning" };
  return { text: "Ready", tone: "success" };
}

export function NotetakerFleet() {
  const [fleet, setFleet] = useState<FleetStatus | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    fetch("/api/settings/fleet", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((f) => setFleet(f))
      .catch(() => setFleet(null))
      .finally(() => setLoaded(true));
  }, []);

  if (!loaded) {
    return <SkeletonCard lines={2} />;
  }

  if (!fleet || fleet.provider === "simulated") {
    return (
      <SettingsGroup title="Room for calls" description="How many calls the notetaker can be in at once." className="mb-8 last:mb-0">
        <SettingsRow
          icon={<Icon name="bot" className="h-4 w-4" />}
          label="Demo mode"
          hint="No bot service is configured, so meetings run against a canned transcript. Set BOT_SERVICE_URL to send real bots."
        >
          <Chip tone="warning">Simulated</Chip>
        </SettingsRow>
      </SettingsGroup>
    );
  }

  if (!fleet.configured) {
    return (
      <SettingsGroup title="Room for calls" description="How many calls the notetaker can be in at once." className="mb-8 last:mb-0">
        <SettingsRow
          icon={<Icon name="bot" className="h-4 w-4" />}
          label="No bot service configured"
          hint="Set BOT_SERVICE_URL (or BOT_SERVICE_URLS for a fleet) so the app has somewhere to send bots."
        >
          <Chip tone="danger">Not set</Chip>
        </SettingsRow>
      </SettingsGroup>
    );
  }

  const { totals, instances } = fleet;
  const summaryTone: "success" | "warning" | "danger" =
    totals.reachable === 0 ? "danger" : totals.freeSlots === 0 ? "warning" : "success";

  return (
    <SettingsGroup
      title="Room for calls"
      description="How many calls the notetaker can be in at once."
      className="mb-8 last:mb-0"
    >
      <SettingsRow
        icon={<Icon name="bot" className="h-4 w-4" />}
        label={`${totals.reachable} of ${totals.instances} instance${totals.instances === 1 ? "" : "s"} up`}
        hint={
          totals.reachable === 0
            ? "No bot instance is answering. New meetings will stay scheduled until one comes back."
            : `${totals.freeSlots} of ${totals.capacity} meeting slot${totals.capacity === 1 ? "" : "s"} free right now.`
        }
      >
        <Chip tone={summaryTone}>
          {summaryTone === "success" ? "Ready" : summaryTone === "warning" ? "At capacity" : "Down"}
        </Chip>
      </SettingsRow>
      {fleet.server && (
        <SettingsRow
          icon={<Server className="h-4 w-4" />}
          label={fleet.server.summary}
          hint={`${fleet.server.now ? `${fleet.server.now.sentence} ` : ""}${fleet.server.advice ?? fleet.server.reason} ${fleet.server.basis}`}
        >
          <Chip tone={fleet.server.tone}>{fleet.server.tone === "warning" ? "Over capacity" : "Fits"}</Chip>
        </SettingsRow>
      )}
      {instances.length > 1 &&
        instances.map((i, n) => {
          const label = instanceLabel(i);
          return (
            <SettingsRow
              key={n}
              icon={<Icon name="bot" className="h-4 w-4" />}
              label={`Instance ${n + 1}`}
              hint={
                i.reachable && i.healthy
                  ? `${i.free} of ${i.capacity} slot${i.capacity === 1 ? "" : "s"} free`
                  : "Not taking meetings"
              }
            >
              <Chip tone={label.tone}>{label.text}</Chip>
            </SettingsRow>
          );
        })}
    </SettingsGroup>
  );
}
