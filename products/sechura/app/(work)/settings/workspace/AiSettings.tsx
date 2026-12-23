"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { CircleAlert, ShieldCheck, Sparkles, Workflow } from "lucide-react";
import type { AiStatus } from "@/lib/ai/status";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { toast } from "@/packages/brand/react/Toaster";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { checkAiConnectionAction, saveAiSettingsAction } from "./ai-actions";
import { attempt } from "@/lib/ui/attempt";

/**
 * The destination is confirmed in a dialog before anything can be sent. The daily limits keep their stored
 * values; Admin sets the limits of the whole suite.
 */
const PROBLEM: Record<string, string> = {
  gateway_unreachable: "Admin did not answer. Check the connection again in a minute.",
  gateway_refused: "Admin refused Sechura's connection. Ask the Owner to check the connection in Admin.",
  gateway_outdated: "This Foxden Admin is too old to say how AI stands. Calls still go to it.",
};

export function AiSettings({ initial, recentAuth }: { initial: AiStatus; recentAuth: boolean }) {
  const router = useRouter();
  const [s, setS] = useState(initial);
  const [confirm, setConfirm] = useState<null | "on" | "off">(null);
  const [busy, setBusy] = useState(false);
  const w = s.workspace;
  const on = w.enabled && !w.destinationChanged;
  const serverOff = s.mode === "off";

  async function save(patch: Record<string, unknown>, done: string): Promise<boolean> {
    setBusy(true);
    const r = await attempt(saveAiSettingsAction(patch));
    setBusy(false);
    if (!r.ok || !r.data) {
      if (r.code === "reauth_required") toast("Confirm it's you to change AI settings.", { tone: "info", action: { label: "Sign in again", onClick: () => { window.location.href = "/reauth?next=/settings/workspace"; } } });
      else toast(r.error ?? "That didn't go through.", { tone: "danger", duration: 9_000 });
      return false;
    }
    setS(r.data);
    toast(done, { tone: "success" });
    router.refresh();
    return true;
  }
  /** While AI is off Sechura asks Admin nothing on its own; an admin checks on request. */
  async function check(): Promise<void> {
    setBusy(true);
    const r = await attempt(checkAiConnectionAction());
    setBusy(false);
    if (!r.ok || !r.data) { toast(r.error ?? "That didn't go through.", { tone: "danger", duration: 9_000 }); return; }
    setS(r.data);
    router.refresh();
  }

  return (
    <section id="ai" className="sx-ai-page" aria-label="AI">
      <section className="sx-ai-hero" data-on={on || undefined} aria-label="AI for this workspace">
        <span className="sx-ai-hero-icon" aria-hidden><Sparkles size={24} strokeWidth={1.75} /></span>
        <div className="sx-ai-hero-text">
          <h2 className="sx-ai-hero-title">{serverOff ? "AI isn't set up on this server" : w.destinationChanged ? "AI is paused" : on ? "AI is on" : "AI is off"}</h2>
          <p className="sx-ai-hero-sub">
            {serverOff ? <>Connect Sechura to Foxden Admin to use AI.</>
              : w.destinationChanged ? <>It was switched on to send data to <strong>{w.enabledFor}</strong>. This server now sends it to <strong>{s.destination}</strong>, so nothing is sent until a manager switches it on again.</>
              : on ? <>Data goes to <strong>{w.enabledFor}</strong>.{w.updatedBy && w.updatedAt ? <> Switched on by {w.updatedBy}, <LocalTime at={w.updatedAt} zone={false} />.</> : null}</>
              : <>Nothing is sent anywhere. Switch it on to use AI columns, AI steps and template drafts; data would go to <strong>{s.destination}</strong>.</>}
          </p>
        </div>
        <button type="button" role="switch" className="sx-switch" aria-checked={on} aria-label={on ? "Switch AI off" : "Switch AI on"} disabled={serverOff || busy}
          onClick={() => setConfirm(on ? "off" : "on")} />
      </section>
      {!recentAuth && <p className="sx-ai-hint">Changing these asks you to <Link href="/reauth?next=/settings/workspace">confirm it&apos;s you</Link> first.</p>}

        <section className="sx-ai-card" aria-labelledby="ai-features" data-idle={!on || undefined}>
          <div className="sx-ai-card-head"><Workflow size={20} strokeWidth={1.75} aria-hidden /><h2 id="ai-features">Features</h2></div>
          <div>
            {([
              ["column", "AI columns", "Summaries, categories, extracted values and owner suggestions on boards"],
              ["step", "AI steps in automations", "Summarise, classify, extract or draft as an automation runs"],
              ["assistant", "Template drafts", "Drafts a template from your description, for you to check before anything is made"],
            ] as const).map(([k, name, hint]) => (
              <div key={k} className="sx-ai-row">
                <div className="sx-ai-row-text"><span className="sx-ai-row-name">{name}</span><span className="sx-ai-row-hint">{hint}</span></div>
                <button type="button" role="switch" className="sx-switch" aria-checked={w.features[k]} aria-label={`${name}: ${w.features[k] ? "on" : "off"}`} disabled={busy}
                  onClick={() => void save({ features: { [k]: !w.features[k] } }, `${name} ${w.features[k] ? "switched off" : "switched on"}.`)} />
              </div>
            ))}
          </div>
          {!on && <p>These apply once AI is switched on.</p>}
        </section>

        {!s.admin?.reached && s.admin?.checked && <p role="status"><CircleAlert size={14} strokeWidth={1.75} aria-hidden /> {PROBLEM[s.admin.problem ?? "gateway_unreachable"]}</p>}
        {s.admin && !s.admin.checked && <button type="button" className="fx-btn fx-btn-sm" onClick={() => void check()} disabled={busy}>Check connection</button>}
        <p className="sx-ai-hint">An AI column sends only the fields it says it reads, and shows its value only to people who can see all of them. A template draft reads only what you write for it. Answers are text, never acted on.</p>

      {confirm && (
        <Dialog open onClose={() => setConfirm(null)}>
          <DialogContent size="md" role="alertdialog">
            <DialogTitle>{confirm === "on" ? "Switch AI on?" : "Switch AI off?"}</DialogTitle>
            <DialogDescription>
              {confirm === "on" ? "AI features will send the record data they read to:" : "Every AI feature stops at once. Values already computed stay; nothing new is sent."}
            </DialogDescription>
            {confirm === "on" && (
              <div className="sx-ai-confirm">
                <aside className="sx-ai-where"><ShieldCheck size={16} strokeWidth={1.75} aria-hidden /><p><strong>{s.destination}</strong></p></aside>
                <p className="sx-ai-hint">If this server later sends data somewhere else, AI stops until a manager switches it on again.</p>
              </div>
            )}
            <DialogFooter>
              <button type="button" className="fx-btn" data-autofocus="" onClick={() => setConfirm(null)} disabled={busy}>Cancel</button>
              <button type="button" className={`fx-btn ${confirm === "on" ? "fx-btn-primary" : "fx-btn-danger"}`} disabled={busy}
                onClick={() => void save(confirm === "on" ? { enabled: true, confirmDestination: s.mode } : { enabled: false }, confirm === "on" ? "AI is on." : "AI is off.").then((ok) => { if (ok) setConfirm(null); })}>
                {confirm === "on" ? "Switch on" : "Switch off"}
              </button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}
