"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Popover, PopoverContent, PopoverTrigger } from "@brand/react/Popover";
import { toast, toastError } from "@brand/react/toast-store";
import { TONES, type Tone } from "@/common/tones";
import { Badge } from "@/components/ui";

/** The tone of the swatch an event came from, when it came from one. */
const swatchOf = (target: EventTarget) => {
  const input = target as HTMLInputElement;
  return input.type === "radio" ? TONES.find((tone) => tone === input.value) : undefined;
};

/**
 * The colour of an option or a stage: radio swatches over `TONES` in a
 * popover. Each swatch is the Badge itself, wearing that tone and the value's
 * own label, so what you pick is exactly what the lists and boards will show:
 * there is no free colour to pick, only the suite's measured ones.
 *
 * In a form it posts the tone under `name`. With `onChange` (a bound server
 * action) it saves on its own, once, when the popover closes: the arrow keys
 * step through radios one change at a time, and six steps are not six saves.
 * A save that comes back `{ error }` puts the old tone back and says why.
 *
 * Opened, focus lands on the tone it holds. A click on a swatch (a press, or
 * a screen reader's, which no key or pointer starts), Enter or Space keeps
 * that tone and closes; the arrow keys only move the choice; Tab closes on
 * the choice made, as a press outside does; Escape closes on the tone it
 * opened with. The browser reports an arrow key's step as a click on the next
 * radio, with no detail, which is also how it reports a press on a swatch's
 * label, so a step is told from a pick by the arrow key before it, not by
 * the click.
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
  /** The control's name: "Colour of Rung". */
  label: string;
  /** What each swatch says: the value's own label. */
  text: string;
  onChange?: (tone: Tone) => Promise<{ error?: string } | void> | void;
  disabled?: boolean;
}) {
  const t = useTranslations("configKit.tones");
  const group = useId();
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState(value);
  // The server's tone wins once a save lands, or after someone else's.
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
          // Tab takes focus out of the swatches but not out of the popover, and a
          // later Escape would reach it from outside, unmarked, and save: so it
          // closes here, on the choice made.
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
                // Where the popover puts focus when it opens.
                data-autofocus={picked === tone ? "" : undefined}
              />
              {/* A label of 60 characters wraps rather than widen the popover past its cap. */}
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
