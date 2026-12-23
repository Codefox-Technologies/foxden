"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Popover, PopoverContent, PopoverTrigger } from "@brand/react/Popover";
import { toast, toastError } from "@brand/react/toast-store";
import { TONES, type Tone } from "@/common/tones";
import { Badge } from "@/components/ui";

/** Null when it came from none. */
const swatchOf = (target: EventTarget) => {
  const input = target as HTMLInputElement;
  return input.type === "radio" ? TONES.find((tone) => tone === input.value) : undefined;
};

/**
 * In a form it posts the tone under `name`. With `onChange` it saves once, when the popover closes: arrow
 * keys step through radios, and six steps are not six saves. A save that comes back `{ error }` puts the
 * old tone back.
 * A click, Enter or Space keeps that tone and closes; Tab closes on the choice made, as a press outside
 * does; Escape closes on the tone it opened with. The browser reports an arrow key's step as a click on
 * the next radio, so a step is told from a pick by the arrow key before it, not by the click.
 */
export function TonePicker({
  value,
  name,
  label,
  text,
  onChange,
  disabled,
}: {
  value: Tone;
  name?: string;
  label: string;
  text: string;
  onChange?: (tone: Tone) => Promise<{ error?: string } | void> | void;
  disabled?: boolean;
}) {
  const t = useTranslations("configKit.tones");
  const group = useId();
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState(value);
  useEffect(() => setPicked(value), [value]);
  const touched = useRef<"pointer" | "arrow" | "escape" | null>(null);

  const close = (tone: Tone) => {
    setOpen(false);
    setPicked(tone);
    if (!onChange || tone === value) return;
    const undo = (error: unknown) => {
      setPicked(value);
      if (typeof error === "string") toast(label, { tone: "danger", description: error });
      else toastError(label, error);
    };
    Promise.resolve(onChange(tone)).then((result) => {
      if (result && result.error) undo(result.error);
    }, undo);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!next) return close(touched.current === "escape" ? value : picked);
        touched.current = null;
        setOpen(true);
      }}
    >
      <PopoverTrigger
        disabled={disabled}
        aria-label={`${label}: ${t(picked)}`}
        title={t(picked)}
        className="fx-btn fx-btn-ghost fx-btn-icon shrink-0"
      >
        <Badge tone={picked} className="fx-chip-dot px-1.5 before:mr-0" />
      </PopoverTrigger>
      {name ? <input type="hidden" name={name} value={picked} /> : null}
      <PopoverContent
        aria-label={label}
        className="p-2"
        onPointerDown={() => (touched.current = "pointer")}
        onKeyDown={(event) => {
          const tone = swatchOf(event.target);
          // The popover closes itself on Escape, and asks us with which tone.
          if (event.key === "Escape") touched.current = "escape";
          // Tab leaves the swatches but not the popover, and a later Escape would reach it from outside, unmarked,
          // and save: so it closes here, on the choice made.
          else if (event.key === "Tab") close(picked);
          else if (tone && (event.key === "Enter" || event.key === " ")) {
            event.preventDefault();
            close(tone);
          } else if (event.key.startsWith("Arrow")) touched.current = "arrow";
        }}
        onClick={(event) => {
          const stepped = touched.current === "arrow";
          touched.current = null;
          const tone = swatchOf(event.target);
          if (tone && !stepped) close(tone);
        }}
      >
        <fieldset className="grid grid-cols-1 gap-0.5">
          <legend className="fx-sr-only">{label}</legend>
          {TONES.map((tone) => (
            <label key={tone} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-secondary">
              <input
                type="radio"
                name={group}
                value={tone}
                checked={picked === tone}
                onChange={() => setPicked(tone)}
                data-autofocus={picked === tone ? "" : undefined}
              />
              <Badge tone={tone} className="max-w-full min-w-0 text-left whitespace-normal [overflow-wrap:anywhere]">
                {text}
              </Badge>
              <span className="text-xs text-muted-foreground">{t(tone)}</span>
            </label>
          ))}
        </fieldset>
      </PopoverContent>
    </Popover>
  );
}
