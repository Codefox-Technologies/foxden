"use client";
import { useState } from "react";
import { request, toastFailure, useResource } from "../admin/ui";
import { toast } from "@/packages/brand/react/Toaster";
import styles from "./Waiting.module.css";
import { CardHeader } from "@/packages/brand/react/Card";
import { Button } from "@/packages/brand/react/controls";
import { Dot } from "@/packages/brand/react/Marks";
import { Link } from "@/packages/brand/react/Link";

export type LeadAlert = { id: string; kind: string; at: string; tone: "urgent" | "warning" | "info"; title: string; detail: string | null;
  interactionId: string | null; acknowledged: { byName: string; at: string } | null };

const timeOf = (iso: string) => new Date(iso).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });

export default function Alerts() {
  const resource = useResource<{ alerts: LeadAlert[]; open: number }>("/api/lead/alerts", 10_000);
  const [busy, setBusy] = useState<string | null>(null);
  const alerts = resource.data?.alerts ?? [];
  const open = alerts.filter(a => !a.acknowledged), done = alerts.filter(a => a.acknowledged);
  async function acknowledge(alert: LeadAlert) {
    setBusy(alert.id);
    try { await request(`/api/lead/alerts/${encodeURIComponent(alert.id)}/ack`, "POST", {}); toast(`Dismissed: ${alert.title}`, { tone: "success" }); }
    catch (failure) { toastFailure(`Couldn’t dismiss: ${alert.title}`, failure); }
    finally { setBusy(null); resource.refresh(); }
  }
  const item = (alert: LeadAlert) => <li key={alert.id} className={styles.alert} data-tone={alert.tone} data-acked={alert.acknowledged ? true : undefined}>
    <Dot tone={alert.acknowledged ? "neutral" : alert.tone === "urgent" ? "urgent" : alert.tone === "warning" ? "attention" : "neutral"} className={styles.led} />
    <div>
      <p className={styles.alertTitle}>{alert.title}</p>
      {alert.detail && <p className={styles.alertDetail}>{alert.detail}</p>}
      <p className={styles.alertMeta}><time dateTime={alert.at}>{timeOf(alert.at)}</time>
        {alert.interactionId && <Link href={`/calls/${encodeURIComponent(alert.interactionId)}`}>Open the call</Link>}
        {alert.acknowledged && <span>Dismissed by {alert.acknowledged.byName}, {timeOf(alert.acknowledged.at)}</span>}</p>
    </div>
    {!alert.acknowledged && <Button type="button" size="sm" disabled={busy !== null} aria-label={`Dismiss: ${alert.title}`}
      onClick={() => acknowledge(alert)}>{busy === alert.id ? "Dismissing…" : "Dismiss"}</Button>}
  </li>;
  return <section className={`fx-card ${styles.alerts}`} aria-label="Needs attention">
    <CardHeader title="Needs attention" count={open.length > 0 ? <span aria-label={`${open.length} open`}>{open.length}</span> : undefined}
      aside={resource.error ? <span className={styles.stale}>Updates have stopped; these may be out of date.</span> : undefined} />
    {!resource.data ? (resource.error ? <p className={styles.quiet}>This list didn’t load. It tries again every few seconds.</p> : <p className={styles.quiet}>Checking what needs you…</p>)
      : open.length === 0 ? <p className={styles.quiet}>Nothing needs you. People who miss calls in a row, callers who may be stuck and anything that couldn’t be done show here for 7 days.</p>
      : <ul className={styles.alertList} aria-label="Needs attention now">{open.map(item)}</ul>}
    {done.length > 0 && <details className={styles.older}><summary>Dismissed ({done.length})</summary>
      <ul className={styles.alertList}>{done.map(item)}</ul></details>}
  </section>;
}
