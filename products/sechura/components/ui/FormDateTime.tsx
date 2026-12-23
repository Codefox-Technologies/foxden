"use client";

import { useRef, useState } from "react";
import { Popover, PopoverContent } from "@/packages/brand/react/Popover";
import { DatePicker, formatDay } from "./DatePicker";

const pad = (n: number) => String(n).padStart(2, "0");
/** The browser's local wall time, as a datetime-local input would post it. */
const wall = (iso: string) => {
  const t = new Date(iso);
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}T${pad(t.getHours())}:${pad(t.getMinutes())}`;
};

/** Posts the wall time (YYYY-MM-DDTHH:mm) under `name`. */
export function FormDateTime({ name, label, defaultValue = "", className }: { name: string; label: string; defaultValue?: string; className?: string }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(defaultValue);
  const close = () => { setOpen(false); ref.current?.focus(); };
  const shown = value ? `${formatDay(value.slice(0, 10))}, ${value.slice(11, 16)}` : "Pick a date and time";
  return (
    <>
      <button ref={ref} type="button" className={`fx-select fx-select-trigger${className ? ` ${className}` : ""}`} aria-label={label} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
        <span className="fx-select-value" data-placeholder={value ? undefined : ""}>{shown}</span>
      </button>
      <input type="hidden" name={name} value={value} />
      {open && (
        <Popover open anchorRef={ref} onOpenChange={(o) => { if (!o) close(); }}>
          <PopoverContent aria-label={label} className="sx-float" side="bottom" align="start" sideOffset={4}>
            <div onClick={(e) => e.preventDefault()}>
              <DatePicker mode="datetime" label={label} value={value ? new Date(value).toISOString() : null}
                onCommit={(v) => { close(); setValue(v ? wall(v) : ""); }} onCancel={close} />
            </div>
          </PopoverContent>
        </Popover>
      )}
    </>
  );
}

/** A day is YYYY-MM-DD; a day and a time is the wall time, YYYY-MM-DDTHH:mm, as a datetime-local input's. */
export function DateSelect({ label, value, onChange, placeholder, id, invalid, describedBy, withTime = false }: {
  label: string; value: string; onChange: (value: string) => void; placeholder?: string;
  id?: string; invalid?: boolean; describedBy?: string;
  withTime?: boolean;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = () => { setOpen(false); ref.current?.focus(); };
  const shown = !value ? (placeholder ?? (withTime ? "Pick a date and time" : "Pick a date")) : withTime ? `${formatDay(value.slice(0, 10))}, ${value.slice(11, 16)}` : formatDay(value);
  return (
    <>
      <button ref={ref} id={id} type="button" className="fx-select fx-select-trigger" aria-label={label} aria-haspopup="dialog" aria-expanded={open}
        aria-invalid={invalid || undefined} aria-describedby={describedBy} onClick={() => setOpen(true)}>
        <span className="fx-select-value" data-placeholder={value ? undefined : ""}>{shown}</span>
      </button>
      {open && (
        <Popover open anchorRef={ref} onOpenChange={(o) => { if (!o) close(); }}>
          <PopoverContent aria-label={label} className="sx-float" side="bottom" align="start" sideOffset={4}>
            <div onClick={(e) => e.preventDefault()}>
              {withTime
                ? <DatePicker mode="datetime" label={label} value={value ? new Date(value).toISOString() : null} onCommit={(v) => { close(); onChange(v ? wall(v) : ""); }} onCancel={close} />
                : <DatePicker label={label} value={value || null} onCommit={(v) => { close(); onChange(v ?? ""); }} onCancel={close} />}
            </div>
          </PopoverContent>
        </Popover>
      )}
    </>
  );
}
