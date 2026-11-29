"use client";
import { useEffect, useState } from "react";
import { Database, Server } from "lucide-react";
import { Chip } from "@brand/react/controls";
import { SkeletonCard } from "@brand/react/Skeleton";
import { SettingsGroup, SettingsRow } from "@brand/react/Frame";
import { Icon } from "@brand/react/icons";
import { AI_NOT_CONNECTED, AI_NOT_READY } from "@/lib/ai-error-messages";
import { AI_PROVIDER_LABEL, useAppConfig } from "./config";

/**
 * System: what this install is wired to, for the admin who runs it.
 *
 * Status rows say what a fallback actually costs rather than naming the env var
 * alone — "notes are extractive, not written" is the consequence; the env var
 * is the fix, and it belongs after the consequence. The fleet panel is the one
 * live, operational read: whether the bot service is up, how many meetings
 * could start right now, and about how many this server could carry at once.
 */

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
      /** lib/bot/capacity.ts's CapacityAdvice: what this server could carry. */
      server?: { summary: string; advice: string | null; reason: string; basis: string; tone: "success" | "warning" };
    };

function instanceLabel(i: FleetInstance): { text: string; tone: "success" | "warning" | "danger" } {
  if (!i.reachable) return { text: "Unreachable", tone: "danger" };
  if (!i.healthy) return { text: "Unhealthy", tone: "danger" };
  if (i.connecting) return { text: "Signing in", tone: "warning" };
  if (i.free === 0) return { text: "In a meeting", tone: "warning" };
  return { text: "Ready", tone: "success" };
}

function FleetPanel() {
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
      <SettingsGroup title="Notetaker fleet" description="The bot workers that join and record your calls." className="mb-8 last:mb-0">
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
      <SettingsGroup title="Notetaker fleet" description="The bot workers that join and record your calls." className="mb-8 last:mb-0">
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
      title="Notetaker fleet"
      description="The bot workers that join and record your calls. This is the live state the app routes on."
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
          hint={`${fleet.server.advice ?? fleet.server.reason} ${fleet.server.basis}`}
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

export function SystemPanel() {
  const cfg = useAppConfig();

  if (!cfg) {
    return <SkeletonCard lines={2} />;
  }

  return (
    <>
      <SettingsGroup
        title="System"
        description="How this install is wired. Everything here is set by environment variables on the server, not from the browser."
        className="mb-8 last:mb-0"
      >
        <SettingsRow
          icon={<Icon name="sparkles" className="h-4 w-4" />}
          label="AI notes"
          hint={
            !cfg.ai ? (
              `Notes fall back to an extractive write-up. ${AI_NOT_CONNECTED}`
            ) : cfg.aiReady === false ? (
              `Notes fall back to an extractive write-up. ${AI_NOT_READY}`
            ) : cfg.aiProvider === "admin" ? (
              <>
                Rough notes are rewritten into a structured summary after each call. Codefox Admin
                chooses the model for each of Arctic&apos;s tiers and sets its limits and spend
                {cfg.adminUsageUrl ? (
                  <>
                    {" "}
                    in{" "}
                    <a
                      href={cfg.adminUsageUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="underline underline-offset-2"
                    >
                      Codefox Admin → Usage
                    </a>
                  </>
                ) : null}
                .
              </>
            ) : (
              "Rough notes are rewritten into a structured summary after each call."
            )
          }
        >
          <Chip tone={cfg.ai && cfg.aiReady !== false ? "success" : "warning"}>
            {cfg.ai && cfg.aiReady !== false ? AI_PROVIDER_LABEL[cfg.aiProvider ?? "admin"] : "Basic"}
          </Chip>
        </SettingsRow>
        <SettingsRow
          icon={<Database className="h-4 w-4" />}
          label="Storage"
          hint={
            cfg.db
              ? "Meetings and transcripts persist across restarts."
              : "Running in memory: everything is lost when the server restarts. Set DATABASE_URL to keep meetings."
          }
        >
          <Chip tone={cfg.db ? "success" : "warning"}>
            {cfg.db ? "Persistent" : "In-memory"}
          </Chip>
        </SettingsRow>
      </SettingsGroup>

      <FleetPanel />
    </>
  );
}
