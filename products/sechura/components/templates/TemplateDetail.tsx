"use client";

import { Select } from "@/packages/brand/react/controls";
import { Alert } from "@/packages/brand/react/Notice";
import Link from "next/link";
import { useId, useState } from "react";
import { ArrowRight, Download, FileText, Globe, LayoutGrid, Loader2, ShieldCheck, Sparkles, Timer, Trash2, Workflow, Gauge } from "lucide-react";
import type { GalleryCard } from "@/templates/gallery";
import { categoryName } from "@/lib/templates/look";
import { TemplateTile } from "./TemplateTile";
import { ICON_SM } from "@/components/ui/icons";
import { BoardPreview } from "./Preview";
import { useStart } from "./start";
import { attempt } from "@/lib/ui/attempt";
import { toast } from "@/packages/brand/react/Toaster";
import { addSamplesAction } from "@/app/(work)/templates/actions";

const NEW_TEAM = "+new";
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function Switch({ on, onChange, label }: { on: boolean; onChange: (on: boolean) => void; label: string }) {
  const id = useId();
  return (
    <div className="sx-tpd-switch">
      <button type="button" role="switch" className="sx-switch" aria-checked={on} aria-labelledby={id} onClick={() => onChange(!on)} />
      <span id={id} onClick={() => onChange(!on)}>{label}</span>
    </div>
  );
}

export function insideLine(c: Pick<GalleryCard, "counts"> & { preview: { samples: number } }): string {
  return [plural(c.counts.boards, "board"), plural(c.counts.views, "view"), c.counts.automations ? plural(c.counts.automations, "automation") : null,
    c.counts.dashboards ? plural(c.counts.dashboards, "dashboard") : null].filter(Boolean).join(" · ");
}

/** Using a template is an admin's. */
export function TemplateDetail({ card, admin, teams, onArchive, focus = null }: {
  card: GalleryCard; admin: boolean; teams: Array<{ key: string; name: string }>; onArchive?: (id: string) => void;
  focus?: "how" | null;
}) {
  // The dialog places focus on its [data-autofocus] once it has opened, after this panel's own effects would
  // have run.
  const howFirst = focus === "how" || undefined;
  // A Solution runs dozens of automations: the first few by name, and how many more (the same names repeat for account stamping).
  const autos = [...new Set(card.preview.automations)];
  const autoLine = autos.length > 6 ? `${autos.slice(0, 5).join("; ")}; and ${autos.length - 5} more` : autos.join("; ");
  const extras = [
    { Icon: Globe, n: card.counts.portal ?? 0, one: "portal section", what: "what clients see and do in their portal" },
    { Icon: Timer, n: card.counts.sla ?? 0, one: "SLA policy", many: "SLA policies", what: "clocks on support or office hours" },
    { Icon: ShieldCheck, n: card.counts.approvals ?? 0, one: "approval policy", many: "approval policies", what: "who signs off, and from what amount" },
    { Icon: FileText, n: card.counts.documents ?? 0, one: "document", what: "PDFs it makes" },
  ].filter((x) => x.n > 0);
  const { state, start, reset } = useStart();
  const [samples, setSamples] = useState(card.preview.samples > 0);
  // A team of the role's key or name is the default, else a new team named for it.
  const [roles, setRoles] = useState<Record<string, string>>(() => Object.fromEntries(card.roles.map((r) => [r.key,
    teams.find((t) => t.key === r.key || t.name.toLowerCase() === r.label.toLowerCase())?.key ?? NEW_TEAM])));
  const busy = state.status === "busy";
  const inUse = state.status === "in_use" ? { board: state.board } : card.inUse;
  const go = (again = false) => start({ key: card.key, name: card.name, samples: samples && card.kind !== "package", teams: roles, again });

  return (
    <div className="sx-tpd" data-colour={card.look.colour}>
      <div className="sx-tpd-preview"><BoardPreview preview={card.preview} /></div>
      <aside className="sx-tpd-side">
        <div className="sx-tpd-title">
          <TemplateTile colour={card.look.colour} icon={card.look.icon} size="lg" />
          <div>
            <p className="sx-tpd-cat">{card.kind === "workspace" ? "Your template" : card.kind === "package" ? `Solution · ${categoryName(card.look.category)}` : `Starter · ${categoryName(card.look.category)}`}</p>
            <h2 className="sx-tpd-name">{card.name}</h2>
          </div>
        </div>
        <p className="sx-tpd-desc">{card.description || card.summary}</p>

        {card.guide && (
          <section className="sx-tpd-how" aria-labelledby="tpd-how">
            <h3 id="tpd-how" tabIndex={-1} className="sx-tpd-h" data-autofocus={howFirst}>How it works</h3>
            <ol className="sx-tpd-steps">{card.guide.map((step, i) => <li key={i}>{step}</li>)}</ol>
          </section>
        )}

        <h3 className="sx-tpd-h">What's inside</h3>
        <ul className="sx-tpd-inside">
          {card.preview.boards.map((b) => (
            <li key={b.key}><LayoutGrid {...ICON_SM} aria-hidden /><span><b>{b.name}</b> {b.views.map((v) => v.name).join(", ")}</span></li>
          ))}
          {card.preview.automations.length > 0 && (
            <li><Workflow {...ICON_SM} aria-hidden /><span><b>{plural(card.preview.automations.length, "automation")}</b> {autoLine}. They wait for your approval before they run.</span></li>
          )}
          {card.preview.dashboards.map((d) => <li key={d.name}><Gauge {...ICON_SM} aria-hidden /><span><b>{d.name}</b> {plural(d.widgets, "widget")}</span></li>)}
          {extras.map(({ Icon, n, one, many, what }) => <li key={one}><Icon {...ICON_SM} aria-hidden /><span><b>{plural(n, one, many)}</b> {what}</span></li>)}
          {card.preview.samples > 0 && <li><Sparkles {...ICON_SM} aria-hidden /><span><b>{plural(card.preview.samples, "sample record")}</b> so it works from the first minute. Archive them whenever you like.</span></li>}
        </ul>
        {card.own && <p className="sx-tpd-by">Saved by {card.own.by}{card.own.source === "import" ? ", imported from a file" : card.own.source === "assistant" ? ", drafted with the assistant" : card.own.source === "guided" ? ", from a guided start" : ""}.</p>}

        <div className="sx-tpd-use">
          {card.roles.length > 0 && admin && !inUse && (
            <fieldset className="sx-tpd-roles">
              <legend>Who plays each role</legend>
              {card.roles.map((r) => (
                <label key={r.key}><span>{r.label}</span>
                  <Select className="fx-select-sm" value={roles[r.key]} onChange={(e) => setRoles((x) => ({ ...x, [r.key]: e.target.value }))}>
                    <option value={NEW_TEAM}>New team: {r.label}</option>
                    {teams.map((t) => <option key={t.key} value={t.key}>{t.name}</option>)}
                  </Select>
                </label>
              ))}
            </fieldset>
          )}
          {card.preview.samples > 0 && card.kind !== "package" && admin && !inUse && (
            <Switch on={samples} onChange={setSamples} label={`Add the ${plural(card.preview.samples, "sample record")}`} />
          )}
          {inUse ? (
            <div className="sx-tpd-inuse" role="status">
              <p><b>In use.</b> {card.inUse?.waiting ? "Some of it still waits for approval in Settings, Changes." : `Its ${plural(card.counts.boards, "board")} ${card.counts.boards === 1 ? "is" : "are"} in this workspace.`}</p>
              <div className="sx-tpd-actions">
                {inUse.board && <Link className="fx-btn fx-btn-primary" href={`/b/${inUse.board}`}>Open the board<ArrowRight {...ICON_SM} aria-hidden /></Link>}
                {admin && card.inUse?.samplesFor && <AddSamples install={card.inUse.samplesFor} label={`Add ${plural(card.preview.samples, "sample record")}`} />}
                {admin && <button type="button" className="fx-btn" disabled={busy} onClick={() => go(true)}>{busy ? "Setting it up…" : "Use it again"}</button>}
              </div>
              {admin && <p className="sx-tpd-note">Using it again adds a second set of boards. The first stays as it is.</p>}
            </div>
          ) : admin ? (
            // A Solution's preview is long: focusing its button would scroll the panel past what it describes.
            <button type="button" className="fx-btn fx-btn-primary fx-btn-touch sx-tpd-go" disabled={busy} onClick={() => go()} data-autofocus={card.kind === "package" || howFirst ? undefined : true}>
              {busy ? <><Loader2 {...ICON_SM} className="sx-spin" aria-hidden />Setting up {card.name}…</> : <>Use template<ArrowRight {...ICON_SM} aria-hidden /></>}
            </button>
          ) : (
            <p className="sx-tpd-note">Only a manager can add a template to the workspace. Ask one, or save your own from a board's menu.</p>
          )}
          {state.status === "error" && <Alert tone="danger" size="sm" live="assertive" onDismiss={reset}>{state.message}{state.reauth && <> <Link href="/reauth" target="_blank">Confirm it&apos;s you</Link></>}</Alert>}
          {card.kind === "package" && admin && !inUse && <p className="sx-tpd-note">Its sample records can be added here once its waiting changes are approved.</p>}
        </div>

        <div className="sx-tpd-more">
          <a className="fx-btn fx-btn-ghost fx-btn-sm" href={`/templates/${card.key}/download`} download><Download {...ICON_SM} aria-hidden />Download</a>
          {card.own?.mayArchive && onArchive && (
            <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" onClick={() => onArchive(card.own!.id)}><Trash2 {...ICON_SM} aria-hidden />Remove from the gallery</button>
          )}
        </div>
      </aside>
    </div>
  );
}

function AddSamples({ install, label }: { install: string; label: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <button type="button" className="fx-btn" disabled={busy} onClick={async () => {
      setBusy(true);
      const r = await attempt(addSamplesAction({ install }));
      setBusy(false);
      if (r.ok && r.data) toast(`Added ${r.data.records} sample records.`, { tone: "success" });
      else toast(r.error ?? "The sample records weren't added.", r.code === "reauth_required"
        ? { tone: "info", action: { label: "Confirm it's you", onClick: () => { window.location.href = `/reauth?next=${encodeURIComponent(window.location.pathname + window.location.search)}`; } } } : { tone: "danger" });
    }}>{busy ? "Adding…" : label}</button>
  );
}
