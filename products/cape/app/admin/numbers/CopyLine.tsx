"use client";
import { useState } from "react";
import { displayNumber } from "../readiness";

export type CopySource = { id: string; clientId: string; label: string; e164: string; country: string | null; recording: boolean };
type NewLine = { e164: string; country: string | null; cape: unknown };

export function useCopyLine(data: { sources?: CopySource[]; clients: { id: string }[] } | null, client: string) {
  const [picked, setPicked] = useState<Record<string, string>>({});
  const clientId = client || (data?.clients.length === 1 ? data.clients[0].id : null);
  const own = data?.sources?.filter(s => s.clientId === clientId) ?? [];
  function source(n: NewLine) {
    return n.cape ? undefined : own.find(s => s.id === picked[n.e164]);
  }
  function field(n: NewLine) {
    if (n.cape || !own.length) return null;
    const selected = source(n);
    const sorted = [...own].sort((a, b) => Number(b.country === n.country) - Number(a.country === n.country));
    return <div>
      <label>Line settings
        <select className="fx-select" value={selected?.id ?? ""} aria-label={"Line settings for " + displayNumber(n.e164)}
          onChange={e => setPicked({ ...picked, [n.e164]: e.target.value })}>
          <option value="">Start fresh</option>
          {sorted.map(s => <option key={s.id} value={s.id}>Copy {s.label} · {displayNumber(s.e164)}</option>)}
        </select>
      </label>
      {selected && <p>Copies the name, greeting, menu and prompts. Recording {selected.recording ? "on" : "off"}. AI off.</p>}
    </div>;
  }
  return { field, source };
}
