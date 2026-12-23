"use client";

import { attempting } from "@/lib/ui/attempt";
import { Alert } from "@/packages/brand/react/Notice";
import { VISIBILITY_COPY } from "@codefox/shared/access/copy.ts";
import { useActionState, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { ArrowRight, Building2, Lock, ShieldCheck } from "lucide-react";
import { fieldKey } from "@/lib/ui/computed-builder";
import { newBoardOps, singularNoun } from "@/lib/ui/board-builder";
import { boardIcon, type BoardColour } from "@/lib/ui/board-look";
import type { TemplateIcon } from "@/lib/templates/look";
import { TemplateTile } from "@/components/templates/TemplateTile";
import { BoardTile } from "@/components/shell/BoardTile";
import { saveChangeSetAction, type BuilderState } from "../../settings/actions";

const KINDS = ["Item", "Task", "Project", "Job", "Client", "Lead", "Campaign"];

export function NewBoardForm({ types, boardKeys, applies, workspace, templates = [], onCancel }: {
  types: Array<{ key: string; name: string }>; boardKeys: string[]; applies: boolean; workspace?: string; onCancel?: () => void;
  templates?: Array<{ key: string; name: string; colour: BoardColour; icon: TemplateIcon }>;
}) {
  const [state, action, pending] = useActionState<BuilderState, FormData>(attempting(saveChangeSetAction), {});
  const [name, setName] = useState("");
  const [recordName, setRecordName] = useState("");
  const [shared, setShared] = useState(false);
  const [existing, setExisting] = useState("");
  const [visibility, setVisibility] = useState("org");
  // What's missing is said in place and focused; the button never silently refuses.
  const [missing, setMissing] = useState<"name" | "records" | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const existingRef = useRef<HTMLSelectElement>(null);
  const existingType = shared && existing ? existing : null;
  const ops = newBoardOps({ name, recordName, existingType, visibility, boardKeys, typeKeys: types.map((t) => t.key), starter: true });
  const key = fieldKey(name.trim(), boardKeys);
  const implied = singularNoun(name) || "Item";
  const noun = (existingType ? types.find((t) => t.key === existingType)?.name : recordName.trim() || implied) || "Item";
  const WHO: Array<[string, string, string, typeof Building2]> = [
    ["org", "Everyone", workspace ? `Everyone in ${workspace}` : "Everyone in the organisation", Building2],
    ["admins", VISIBILITY_COPY.admins.label, VISIBILITY_COPY.admins.blurb, ShieldCheck],
    ["private", "Private", "Only the people you add", Lock],
  ];
  const check = (e: FormEvent<HTMLFormElement>) => {
    const gap = !name.trim() ? "name" : shared && !existing ? "records" : null;
    if (!gap) return;
    e.preventDefault();
    setMissing(gap);
    (gap === "name" ? nameRef : existingRef).current?.focus();
  };
  return (
    <form action={action} onSubmit={check} noValidate className="sx-nb" aria-label="New board">
      <div className="sx-nb-head">
        {/* The colour is derived from the board's id once it exists. */}
        <BoardTile colour="plum" icon={boardIcon(noun, name)} size="lg" />
        <input ref={nameRef} className="sx-nb-name" aria-label="Board name" value={name} maxLength={200} aria-required="true" autoFocus placeholder="Name your board"
          aria-invalid={missing === "name" || undefined} aria-describedby={missing === "name" ? "nb-name-missing" : undefined}
          onChange={(e) => { setName(e.target.value); if (missing === "name") setMissing(null); }} />
      </div>
      {missing === "name" && <p id="nb-name-missing" role="alert" className="fx-error sx-nb-missing">Name the board first.</p>}

      {templates.length > 0 && (
        <div className="sx-nb-tpl" role="group" aria-label="Or start from a template">
          <span className="sx-nb-tpl-q">Or start from a template</span>
          {templates.map((t) => (
            <Link key={t.key} className="sx-nb-tpl-chip" href={`/templates?t=${t.key}`}><TemplateTile colour={t.colour} icon={t.icon} size="sm" />{t.name}</Link>
          ))}
          <Link className="sx-nb-tpl-all" href="/templates">All templates<ArrowRight size={14} aria-hidden /></Link>
        </div>
      )}

      <fieldset className="sx-nb-set" disabled={shared}>
        <legend className="sx-nb-legend">What's on it?</legend>
        <div className="sx-nb-chips" role="group" aria-label="Each record is a">
          {KINDS.map((k) => (
            <button key={k} type="button" aria-pressed={recordName.trim() === k} className="sx-nb-chip" onClick={() => setRecordName(k)}>{k}s</button>
          ))}
        </div>
        <label className="sx-nb-q">Call each record a…
          <input className="fx-input fx-input-sm" value={recordName} maxLength={200} onChange={(e) => setRecordName(e.target.value)} placeholder={implied} />
        </label>
      </fieldset>
      {types.length > 0 && (
        <div className="sx-nb-shared">
          <label className="sx-nb-check"><input type="checkbox" className="sx-check" checked={shared} onChange={(e) => setShared(e.target.checked)} />
            Use the records of another board instead</label>
          {shared && (
            <label className="sx-nb-q">Records on it
              <select ref={existingRef} className="fx-select" value={existing} aria-invalid={missing === "records" || undefined}
                onChange={(e) => { setExisting(e.target.value); if (missing === "records") setMissing(null); }}>
                <option value="">Choose…</option>
                {types.map((t) => <option key={t.key} value={t.key}>{t.name} (shares its columns with the other {t.name} boards)</option>)}
              </select>
            </label>
          )}
          {shared && missing === "records" && <p role="alert" className="fx-error sx-nb-missing">Choose whose records it shows.</p>}
        </div>
      )}

      <fieldset className="sx-nb-set">
        <legend className="sx-nb-legend">Who can see it</legend>
        <div className="sx-nb-who">
          {WHO.map(([v, title, line, Icon]) => (
            <label key={v} className="sx-nb-opt">
              <input type="radio" name="visibility" value={v} checked={visibility === v} onChange={() => setVisibility(v)} />
              <Icon size={20} strokeWidth={1.75} aria-hidden className="sx-nb-opt-icon" />
              <span className="sx-nb-opt-words"><span className="sx-nb-opt-title">{title}</span><span className="sx-nb-opt-line">{line}</span></span>
            </label>
          ))}
        </div>
      </fieldset>

      <p className="sx-nb-starts">{existingType
        ? `It shows the ${noun} records and columns you already have.`
        : "It starts with Owner, Status and Due date. Add any other column from the + in its header."}
        {!applies && " Your board is proposed, and made once a manager approves it."}</p>

      <input type="hidden" name="ops" value={JSON.stringify(ops)} />
      <input type="hidden" name="summary" value={`Add the board ${name.trim()}`} />
      <input type="hidden" name="then" value={`/b/${key}`} />
      {state.error && <Alert tone="danger" live="assertive">{state.error}{state.reauth && <> <Link href="/reauth" target="_blank">Confirm it&apos;s you</Link></>}</Alert>}
      {state.notice && <Alert tone="info">{state.notice}</Alert>}
      <div className="sx-nb-foot">
        {onCancel && <button type="button" className="fx-btn fx-btn-ghost" onClick={onCancel}>Cancel</button>}
        <button className="fx-btn fx-btn-primary" type="submit" disabled={pending}>
          {pending ? "Creating…" : applies ? "Create board" : "Propose board"}</button>
      </div>
    </form>
  );
}
