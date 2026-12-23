"use client";

import type { ReactNode } from "react";
import { Button } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import { Alert, Progress } from "@/packages/brand/react/Notice";
import { PRESS_ICON, type PressSource } from "./sources";
import "./press.css";

/**
 * It holds no state of its own: the place does, so its editor and its previews share it. Drawn only
 * while the studio's tier is ready (the place decides).
 */
export function StudioPress({
  id,
  title = "Draft with the studio",
  label = "What should it say?",
  placeholder,
  value,
  onValue,
  max = 1000,
  picked,
  onAdd,
  onRemove,
  note = "Drafts in your voice. You still choose what goes out.",
  pressLabel = "Draft it",
  onPress,
  busy = false,
  busyWords = "Drafting, about twenty seconds",
  error,
  children,
}: {
  id: string;
  title?: string;
  label?: string;
  placeholder?: string;
  value: string;
  onValue: (v: string) => void;
  max?: number;
  picked: PressSource[];
  onAdd?: () => void;
  onRemove: (id: string) => void;
  note?: string;
  pressLabel?: string;
  onPress: () => void;
  busy?: boolean;
  busyWords?: string;
  error?: string | null;
  /** The proposal, once it came back: drawn in place of the fields. */
  children?: ReactNode;
}) {
  return (
    <section className="growth-press" aria-labelledby={`${id}-title`} aria-busy={busy || undefined}>
      <div className="growth-press-head">
        <span className="growth-press-mark" aria-hidden="true">
          <Icon name="sparkles" size={14} />
        </span>
        <h2 className="growth-press-title" id={`${id}-title`}>
          {title}
        </h2>
      </div>
      {children ?? (
        <>
          <Field label={label}>
            <Input value={value} onValueChange={onValue} maxLength={max} placeholder={placeholder} disabled={busy} />
          </Field>
          <div className="growth-press-from">
            <span className="growth-press-from-label">From</span>
            <ul className="growth-press-chips" aria-label="What it writes from">
              {picked.map((s) => (
                <li key={s.id} className="growth-press-chip" data-kind={s.kind}>
                  <span className="growth-press-chip-mark" aria-hidden="true">
                    <Icon name={PRESS_ICON[s.kind]} size={14} />
                  </span>
                  <span className="growth-press-chip-text">
                    <span className="growth-press-chip-title">{s.title}</span>
                    {s.sub ? <span className="growth-press-chip-sub">{s.sub}</span> : null}
                  </span>
                  <Button type="button" size="sm" variant="ghost" className="fx-btn-icon" aria-label={`Remove ${s.title}`} onClick={() => onRemove(s.id)} disabled={busy}>
                    <Icon name="x" size={14} />
                  </Button>
                </li>
              ))}
              {onAdd ? (
                <li>
                  <Button type="button" size="sm" variant="ghost" onClick={onAdd} disabled={busy}>
                    <Icon name="plus" size={14} /> Add
                  </Button>
                </li>
              ) : null}
            </ul>
          </div>
          {busy ? <Progress indeterminate label={busyWords} size="sm" /> : null}
          {error ? (
            <Alert tone="warning" size="sm">
              {error}
            </Alert>
          ) : null}
          <div className="growth-press-foot">
            <span className="growth-press-note">{note}</span>
            <Button type="button" size="sm" variant="secondary" onClick={onPress} loading={busy} leading={<Icon name="sparkles" size={14} />}>
              {busy ? "Drafting…" : pressLabel}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
