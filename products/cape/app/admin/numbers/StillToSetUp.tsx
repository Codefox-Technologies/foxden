"use client";

import Link from "next/link";
import { PHONE, useInAdmin } from "../InAdmin";
import { buttonClass } from "@/packages/brand/react/controls";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import Linked from "../../components/Linked";
import type { OutboundStatusView } from "../calling/outbound-layers";
import { ApiError, useResource } from "../ui";
import styles from "../Admin.module.css";

type HealthRow = { key: string; tone: "on" | "warn" | "danger" | "off"; why?: string; fix?: string | null };
type Step = { id: string; label: string; detail: string; note?: string; action: string; href: string };
/** The check's id never shows. */
const PROVIDER_NEEDS: Record<string, string> = { key: "the account key", resources: `a number connected to ${PHONE}`, "join-app": "the app your team answers with",
  "preflight-app": "the headset check app", engine: `${PHONE}’s engine running on this account` };
const list = (items: string[]) => items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;

export default function StillToSetUp({ hasHours }: { hasHours: boolean | null }) {
  const provider = useResource<{ health: { rows: HealthRow[] } | null; configured?: boolean }>("/api/admin/provider/health");
  const twilio = useResource<{ health: { rows: HealthRow[] } }>("/api/admin/provider/twilio/health");
  const users = useResource<{ users: { active: boolean; invitedAt?: string | null }[] }>("/api/admin/users");
  const outbound = useResource<{ status: OutboundStatusView }>("/api/admin/calling/status");
  const inAdmin = useInAdmin();

  const onTwilio = provider.data?.health === null;
  const rows = (onTwilio ? twilio.data?.health.rows : provider.data?.health?.rows) ?? null;
  const missing = (onTwilio ? ["key", "resources", "join-app", "preflight-app", "engine"] : ["key", "resources", "engine"]).filter(key => rows?.find(r => r.key === key)?.tone !== "on");
  const notConnected = (provider.error instanceof ApiError && ["provider_not_connected", "provider_credentials_unreadable"].includes(provider.error.code)) || (onTwilio && provider.data?.configured === false);
  const geo = onTwilio ? rows?.find(r => r.key === "geo" && r.tone !== "on" && r.tone !== "off") : undefined;

  const steps: (Step | false | undefined)[] = [
    (notConnected || !!rows && missing.length > 0 || !!geo) && { id: "provider", label: "Connect your phone account", action: "Open Phone provider", href: "/admin/provider",
      detail: notConnected ? `${PHONE} answers calls through your own ${onTwilio ? "Twilio" : "Telnyx"} account. Nothing else works until calls can reach ${PHONE}.`
        : missing.length ? `Connected, but not ready yet. Still needed: ${list(missing.map(k => PROVIDER_NEEDS[k] ?? k))}.` : "Connected, but your account blocks some calls.",
      note: geo && `${geo.why}.${geo.fix ? ` Fix: ${geo.fix}` : ""}` },
    outbound.data?.status.home?.chosen === false && { id: "home", label: "Choose your home country", action: "Open Calling rules", href: "/admin/calling#where",
      detail: "Where your numbers and the people you call are. A number typed without a country code is read as one from there." },
    hasHours === false && { id: "hours", label: "Set your opening hours", action: "Open Opening hours", href: "/admin/hours", detail: `Until you set them, ${PHONE} answers calls at any time of day.` },
    // Everyone active takes calls, managers too, so one person answering alone has nothing left to do here.
    !!users.data && !users.data.users.some(u => u.active && !u.invitedAt) && { id: "people", label: "Invite your team", action: "Open People", href: inAdmin.people ?? "/admin/users",
      detail: `Everyone active in ${PHONE} takes calls, managers too.` },
  ];
  const left = steps.filter((step): step is Step => !!step);
  if (!left.length) return null;
  return <SettingsSection title="Still to set up" description={left.length === 1 ? "One thing is left before your team can take calls." : `${left.length} things are left before your team can take calls.`}>
    <ol className={styles.checklist}>{left.map((step, index) => <li key={step.id}><div className={styles.stepRow}>
      <span className={styles.stepIndex} aria-hidden>{index + 1}</span>
      <div className={styles.stepText}><h3>{step.label}</h3><p>{step.detail}</p>{step.note && <p className={styles.readingNote}><Linked text={step.note} /></p>}</div>
      <div className={styles.stepEnd}><Link className={buttonClass({ size: "sm", variant: index ? "secondary" : "primary" })} href={step.href}>{step.action}</Link></div>
    </div></li>)}</ol>
  </SettingsSection>;
}
