"use client";

import { useState } from "react";
import { ArrowUp, Sparkles } from "lucide-react";
import { openAssistant } from "@/packages/brand/react/keys";
import { ICON_SM } from "@/components/ui/icons";

/**
 * The assistant runs as this person, on what they can read; a change is a card they confirm before a proposal
 * goes to review.
 */
const SUGGESTIONS = [
  "Set up a board for client projects, with stages and a due date",
  "Track service jobs with an engineer, a site and a visit date",
  "Requests that need a manager's approval over £1,000",
];

export function AskAssistant({ canPropose }: { canPropose: boolean }) {
  const [q, setQ] = useState("");
  const ask = (text: string) => openAssistant(text.trim());
  return (
    <section className="sx-fr-card sx-fr-ask" aria-labelledby="fr-ask">
      <header className="sx-fr-card-head">
        <span className="sx-fr-card-icon" aria-hidden="true"><Sparkles {...ICON_SM} /></span>
        <h2 id="fr-ask" className="sx-fr-card-title">Ask the assistant</h2>
      </header>
      <p className="sx-fr-card-text">{canPropose ? "Describe the work you track. It drafts the boards and columns for you to review before anything changes." : "Ask about anything you can see here."}</p>
      <form className="sx-fr-ask-box" onSubmit={(e) => { e.preventDefault(); if (q.trim()) ask(q); }}>
        <input aria-label="What do you want to track?" placeholder="What do you want to track?" value={q} maxLength={2000} onChange={(e) => setQ(e.target.value)} />
        <button type="submit" className="sx-fr-ask-send" aria-label="Ask" disabled={!q.trim()}><ArrowUp {...ICON_SM} aria-hidden /></button>
      </form>
      {canPropose && (
        <ul className="sx-fr-chips" aria-label="Try one of these">
          {SUGGESTIONS.map((s) => <li key={s}><button type="button" className="sx-fr-chip" onClick={() => ask(s)}>{s}</button></li>)}
        </ul>
      )}
    </section>
  );
}
