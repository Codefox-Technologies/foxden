"use client";

import { useRef, useState } from "react";
import { Popover, PopoverContent } from "@/packages/brand/react/Popover";
import { Picker, type PickOption } from "./Picker";

export function Select({ label, value, options, onChange, placeholder = "Choose…", disabled = false, clearable = false, ...control }: {
  id?: string;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
  "aria-required"?: boolean;
  label: string;
  value: string;
  options: readonly PickOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  clearable?: boolean;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const current = options.find((o) => o.id === value);
  const close = () => { setOpen(false); ref.current?.focus(); };
  return (
    <>
      <button {...control} ref={ref} type="button" className="fx-select fx-select-trigger" aria-label={label} aria-haspopup="listbox" aria-expanded={open}
        disabled={disabled} onClick={() => setOpen(true)}>
        <span className="fx-select-value" data-placeholder={current ? undefined : ""}>{current?.label ?? placeholder}</span>
      </button>
      {open && (
        <Popover open anchorRef={ref} onOpenChange={(o) => { if (!o) close(); }}>
          <PopoverContent aria-label={label} className="sx-float" side="bottom" align="start" sideOffset={4}>
            {/* A form usually wraps the field in its <label>: a press on an option must not be the label's
                click on the button, which would open the picker again. */}
            <div onClick={(e) => e.preventDefault()}>
              <Picker label={label} heading="People" options={options} value={current ? [current.id] : []} clearable={clearable}
                onCommit={(v) => { close(); onChange(typeof v === "string" ? v : ""); }} onCancel={close} />
            </div>
          </PopoverContent>
        </Popover>
      )}
    </>
  );
}

/**
 * The choice is posted under `name` by a hidden input, so server-rendered forms (FormData, GET filters) keep
 * their contract.
 */
export function FormSelect({ name, defaultValue = "", submitOnChange = false, ...rest }: {
  name: string;
  defaultValue?: string;
  label: string;
  options: readonly PickOption[];
  placeholder?: string;
  disabled?: boolean;
  clearable?: boolean;
  submitOnChange?: boolean;
}) {
  const [value, setValue] = useState(defaultValue);
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Select {...rest} value={value} onChange={(v) => {
        setValue(v);
        if (submitOnChange && input.current && v !== value) { input.current.value = v; input.current.form?.requestSubmit(); }
      }} />
      <input ref={input} type="hidden" name={name} value={value} />
    </>
  );
}
