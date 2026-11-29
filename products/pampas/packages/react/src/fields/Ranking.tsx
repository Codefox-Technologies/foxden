"use client";
import { useState } from "react";
import { formatString } from "@codefoxai/pampas-core";
import type { FieldProps } from "./types";

// Buttons ARE the mechanism (keyboard-complete by construction) — no drag dependency;
// pointer drag is a later polish, not a v1 requirement.
export default function RankingField({ field, value, onChange, error, strings, id }: FieldProps) {
  const options = field.options ?? [];
  const [announcement, setAnnouncement] = useState("");
  const describedById = error ? `${id}-error` : field.hint ? `${id}-hint` : undefined;
  const labels = new Map(options.map((o) => [o.id, o.label]));
  // Rendered order: the committed permutation when answered, definition order before.
  // Stale ids drop out and unranked ids append, so the list always shows every option once.
  const answered = Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && labels.has(v)) : [];
  const order = [...answered, ...options.map((o) => o.id).filter((optionId) => !answered.includes(optionId))];
  const move = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= order.length) return;
    const next = [...order];
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next); // the first interaction commits the FULL current order — §5's complete permutation
    setAnnouncement(formatString(strings.rankingMoved, { label: labels.get(order[index]) ?? order[index], position: target + 1, total: order.length }));
  };
  return (
    // The shell's <span id="…-label"> names the group (ranking rides the isGroupField route).
    <div className="pf-ranking" role="group" aria-labelledby={`${id}-label`} aria-describedby={describedById}>
      <ol className="pf-ranking-list">
        {order.map((optionId, index) => {
          const label = labels.get(optionId) ?? optionId;
          return (
            <li key={optionId} className="pf-ranking-item">
              <span className="pf-ranking-position" aria-hidden="true">{index + 1}</span>
              <span className="pf-ranking-option">{label}</span>
              <span className="pf-ranking-controls">
                <button type="button" className="pf-ranking-move" disabled={index === 0}
                  aria-label={formatString(strings.rankingMoveUp, { label })} onClick={() => move(index, -1)}>↑</button>
                <button type="button" className="pf-ranking-move" disabled={index === order.length - 1}
                  id={index === 0 ? id : undefined} // the first ENABLED control wears the shell id — error focus targets it (Up on the first item is always disabled)
                  aria-label={formatString(strings.rankingMoveDown, { label })} onClick={() => move(index, 1)}>↓</button>
              </span>
            </li>
          );
        })}
      </ol>
      <span className="pf-sr-only" aria-live="polite" aria-atomic="true">{announcement}</span>
    </div>
  );
}
