"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, Pencil } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@brand/react/Popover";
import { useDebounced } from "@brand/react/use-debounced";
import { apiFetch } from "@codefox/shared/http/client";
import { Badge, Button, Field, Input, Select, Textarea, cx } from "@/components/ui";
import { requiredLabel } from "@/components/required-label";
import type { SearchResults } from "@/modules/search/repository";
import { RECORD_NOUN, customInputName, type CustomField, type CustomOption, type LinkTarget } from "@/modules/custom-fields/values";

/**
 * A multi-select's options as ticks in a popover (Corwin, #1678 drew a
 * one-line box for it). In a form it posts the values under `name`, joined by
 * commas as `parseCustomValue` reads them. With `onSave` (a record page) it
 * saves once, when the popover closes, and only when the ticks changed; a
 * refusal puts the old ticks back and says why under the chips.
 */
export function MultiSelectPicker({
  id,
  name,
  label,
  options,
  value,
  onSave,
}: {
  /** From `Field`, which labels the trigger by it. */
  id?: string;
  name?: string;
  label: string;
  options: readonly CustomOption[];
  value: readonly string[];
  onSave?: (joined: string) => Promise<{ error?: string } | void>;
}) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string[]>([...value]);
  const [error, setError] = useState<string | null>(null);
  const saved = value.join(",");
  // The server's ticks win once a save lands, or after someone else's.
  useEffect(() => setPicked(saved ? saved.split(",") : []), [saved]);

  // An archived option the record holds stays tickable, so a save never drops it.
  const offered = options.filter((o) => !o.archived || picked.includes(o.value));
  const optionOf = (v: string) => options.find((o) => o.value === v);
  const toggle = (v: string) => setPicked((now) => (now.includes(v) ? now.filter((x) => x !== v) : [...now, v]));

  const close = () => {
    setOpen(false);
    const joined = offered.filter((o) => picked.includes(o.value)).map((o) => o.value).join(",");
    if (!onSave || joined === saved) return;
    setError(null);
    void Promise.resolve(onSave(joined)).then((result) => {
      if (result && result.error) {
        setPicked([...value]);
        setError(result.error);
      }
    });
  };

  const chips = picked.length ? (
    <span className="inline-flex min-w-0 flex-wrap gap-1">
      {picked.map((v) => (
        <Badge key={v} tone={optionOf(v)?.tone ?? "neutral"}>
          {optionOf(v)?.label ?? v}
        </Badge>
      ))}
    </span>
  ) : (
    <span className="text-muted-foreground">{onSave ? "-" : "Choose…"}</span>
  );

  return (
    <span className={cx("inline-flex flex-col", !onSave && "w-full")}>
      <Popover open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
        <PopoverTrigger
          id={id}
          aria-label={`${label}: ${picked.map((v) => optionOf(v)?.label ?? v).join(", ") || "none"}`}
          className={
            onSave
              ? "group/inline inline-flex items-center justify-end gap-1 text-left"
              : "fx-input flex min-h-9 w-full items-center justify-between gap-2 text-left"
          }
        >
          {chips}
          {onSave ? (
            <Pencil className="size-3 shrink-0 text-muted-foreground/0 group-hover/inline:text-muted-foreground/60 [@media(hover:none)]:text-muted-foreground/60" aria-hidden />
          ) : (
            <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          )}
        </PopoverTrigger>
        <PopoverContent aria-label={label} className="max-h-72 w-64 max-w-[calc(100vw-2rem)] overflow-y-auto p-2">
          <fieldset className="grid gap-0.5">
            <legend className="fx-sr-only">{label}</legend>
            {offered.length === 0 ? <p className="px-2 py-1.5 text-xs text-muted-foreground">No options yet.</p> : null}
            {offered.map((o, i) => (
              <label key={o.value} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-secondary">
                <input
                  type="checkbox"
                  className="size-4 shrink-0"
                  checked={picked.includes(o.value)}
                  onChange={() => toggle(o.value)}
                  data-autofocus={i === 0 ? "" : undefined}
                />
                <Badge tone={o.tone ?? "neutral"} className="max-w-full min-w-0 text-left whitespace-normal [overflow-wrap:anywhere]">
                  {o.label}
                </Badge>
              </label>
            ))}
          </fieldset>
        </PopoverContent>
      </Popover>
      {name ? <input type="hidden" name={name} value={offered.filter((o) => picked.includes(o.value)).map((o) => o.value).join(",")} /> : null}
      {error ? <span className="mt-0.5 block text-xs text-danger-600" role="alert">{error}</span> : null}
    </span>
  );
}

/** The pencil a record page's value is edited from. */
const pencil = (
  <Pencil className="size-3 shrink-0 text-muted-foreground/0 group-hover/inline:text-muted-foreground/60 [@media(hover:none)]:text-muted-foreground/60" aria-hidden />
);

/** The amount box and the currency dropdown, side by side: what a form posts and a record page's popover holds. */
export function MoneyBoxes({ id, name, label, currencies, amount, currency, onAmount, onCurrency, required }: {
  id?: string;
  /** The field's name, for the two boxes' accessible names where no <label> points at them (the record page's popover). */
  label?: string;
  name?: string;
  currencies: readonly string[];
  amount?: string;
  currency?: string;
  onAmount?: (value: string) => void;
  onCurrency?: (value: string) => void;
  required?: boolean;
}) {
  // A currency taken off the list stays offered on a record that holds it.
  const offered = currency && !currencies.includes(currency) ? [...currencies, currency] : currencies;
  return (
    <span className="flex gap-2">
      <Input
        id={id}
        name={name}
        inputMode="decimal"
        placeholder="12 500.50"
        {...(label ? { "aria-label": `${label}, amount` } : {})}
        className="min-w-0 flex-1"
        required={required}
        {...(onAmount ? { value: amount ?? "", onChange: (e) => onAmount(e.target.value), "data-autofocus": "" } : { defaultValue: amount })}
      />
      <Select
        name={name ? `${name}.currency` : undefined}
        aria-label={label ? `${label}, currency` : "Currency"}
        className="w-24"
        search={false}
        {...(onCurrency ? { value: currency ?? offered[0], onChange: (e) => onCurrency(e.target.value) } : { defaultValue: currency ?? offered[0] })}
      >
        {offered.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
      </Select>
    </span>
  );
}

/**
 * A money value edited on a record page (Corwin): the amount and its
 * currency in a popover, saved with Save as "12500.50 USD" through the same
 * rule as every other write, or cleared. A refusal stays in the popover.
 */
export function MoneyPicker({ label, currencies, value, display, onSave }: {
  label: string;
  currencies: readonly string[];
  /** The value as `customValueInput` writes it: "12500.50 USD", or "". */
  value: string;
  display: ReactNode;
  onSave: (typed: string) => Promise<{ error?: string } | void>;
}) {
  const [held = "", heldCurrency] = value.split(" ");
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState(held);
  const [currency, setCurrency] = useState(heldCurrency ?? currencies[0] ?? "");
  const [error, setError] = useState<string | null>(null);
  const save = (typed: string) =>
    void Promise.resolve(onSave(typed)).then((result) => {
      if (result && result.error) setError(result.error);
      else setOpen(false);
    });
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setAmount(held);
          setCurrency(heldCurrency ?? currencies[0] ?? "");
          setError(null);
        }
      }}
    >
      <PopoverTrigger aria-label={`Edit ${label}`} className="group/inline inline-flex items-center justify-end gap-1 text-left">
        {display ?? <span className="text-muted-foreground">-</span>}
        {pencil}
      </PopoverTrigger>
      <PopoverContent aria-label={label} className="w-72 max-w-[calc(100vw-2rem)] p-3">
        <form
          className="grid gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            save(amount.trim() ? `${amount.trim()} ${currency}` : "");
          }}
        >
          <MoneyBoxes label={label} currencies={currencies} amount={amount} currency={currency} onAmount={setAmount} onCurrency={setCurrency} />
          {error ? <span className="text-xs text-danger-600" role="alert">{error}</span> : null}
          <span className="flex justify-end gap-2">
            {held ? (
              <Button type="button" variant="ghost" size="sm" onClick={() => save("")}>
                Clear
              </Button>
            ) : null}
            <Button type="submit" variant="primary" size="sm">
              Save
            </Button>
          </span>
        </form>
      </PopoverContent>
    </Popover>
  );
}

type Found = { id: string; name: string; hint: string | null };

/** The record search's hits of one record type, as a relation offers them. */
function foundOf(target: LinkTarget, r: SearchResults): Found[] {
  switch (target) {
    case "lead":
      return r.people.filter((p) => p.leadId).map((p) => ({ id: p.leadId!, name: p.name, hint: p.companyName ?? p.email }));
    case "contact":
      return r.people.map((p) => ({ id: p.id, name: p.name, hint: p.companyName ?? p.email }));
    case "company":
      return r.companies.map((c) => ({ id: c.id, name: c.name, hint: c.location ?? c.website }));
    case "deal":
      return r.deals.map((d) => ({ id: d.id, name: d.title, hint: [d.companyName, d.stageName].filter(Boolean).join(" · ") || null }));
  }
}

/**
 * A relation's record, picked with the record search the command palette uses
 * (`/api/search`; Corwin): type a name, pick one of its kind. In a form
 * it posts the record's id under `name`; on a record page (`onSave`) a pick
 * saves at once, and Remove link clears it.
 */
export function RelationPicker({ id, name, label, target, value, display, onSave }: {
  /** From `Field`, which labels the trigger by it. */
  id?: string;
  name?: string;
  label: string;
  target: LinkTarget;
  value: { id: string; name: string } | null;
  /** A record page's link to the record, drawn beside the pencil. */
  display?: ReactNode;
  onSave?: (id: string) => Promise<{ error?: string } | void>;
}) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState(value);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Found[]>([]);
  const [error, setError] = useState<string | null>(null);
  const term = useDebounced(query.trim(), 180);
  const noun = RECORD_NOUN[target];
  useEffect(() => setPicked(value), [value?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (term.length < 2) return setFound([]);
    const abort = new AbortController();
    apiFetch<SearchResults>(`/api/search?q=${encodeURIComponent(term)}`, { signal: abort.signal })
      .then((r) => setFound(foundOf(target, r)))
      .catch(() => undefined);
    return () => abort.abort();
  }, [term, target]);

  const choose = (next: Found | null) => {
    setError(null);
    if (!onSave) {
      setPicked(next);
      setOpen(false);
      return;
    }
    void Promise.resolve(onSave(next?.id ?? "")).then((result) => {
      if (result && result.error) setError(result.error);
      else setOpen(false);
    });
  };

  return (
    <span className={cx("inline-flex flex-col", !onSave && "w-full")}>
      <span className={cx("inline-flex items-center gap-1", onSave && "justify-end")}>
        {onSave ? display : null}
        <Popover open={open} onOpenChange={(next) => (setOpen(next), next && (setQuery(""), setError(null)))}>
          <PopoverTrigger
            id={id}
            aria-label={onSave ? `Edit ${label}` : `${label}: ${picked?.name ?? "none"}`}
            className={onSave ? "group/inline inline-flex items-center" : "fx-input flex min-h-9 w-full items-center justify-between gap-2 text-left"}
          >
            {onSave ? (
              <>
                {display ? null : <span className="text-muted-foreground">-</span>}
                {pencil}
              </>
            ) : (
              <>
                <span className={cx("truncate", !picked && "text-muted-foreground")}>{picked?.name ?? `Choose a ${noun}…`}</span>
                <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              </>
            )}
          </PopoverTrigger>
          <PopoverContent aria-label={label} className="w-72 max-w-[calc(100vw-2rem)] p-2">
            <Input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Search for a ${noun}`}
              aria-label={`Search for a ${noun}`}
              data-autofocus=""
            />
            <ul className="mt-1 grid max-h-64 gap-0.5 overflow-y-auto">
              {found.map((f) => (
                <li key={f.id}>
                  <button type="button" className="flex w-full flex-col rounded-md px-2 py-1.5 text-left hover:bg-secondary" onClick={() => choose(f)}>
                    <span className="truncate text-sm">{f.name}</span>
                    {f.hint ? <span className="truncate text-xs text-muted-foreground">{f.hint}</span> : null}
                  </button>
                </li>
              ))}
              {term.length >= 2 && found.length === 0 ? <li className="px-2 py-1.5 text-xs text-muted-foreground">No {noun} matches.</li> : null}
            </ul>
            {picked ? (
              <button type="button" className="mt-1 w-full rounded-md px-2 py-1.5 text-left text-xs text-danger-600 hover:bg-secondary" onClick={() => choose(null)}>
                Remove link
              </button>
            ) : null}
            {error ? <p className="px-2 py-1 text-xs text-danger-600" role="alert">{error}</p> : null}
          </PopoverContent>
        </Popover>
      </span>
      {name ? <input type="hidden" name={name} value={picked?.id ?? ""} /> : null}
    </span>
  );
}

/** One field's box in a create form, by type: the browser's own date, number, email and phone boxes, a dropdown, the ticks. */
function CustomInput({
  field,
  typed,
  typedCurrency,
  id,
  required = false,
}: {
  field: CustomField;
  typed: string;
  typedCurrency?: string;
  /** From `Field`, which labels the box by it. */
  id?: string;
  required?: boolean;
}) {
  const name = customInputName(field.key);
  const offered = field.options.filter((o) => !o.archived);
  switch (field.type) {
    case "textarea":
      return <Textarea id={id} name={name} rows={3} defaultValue={typed} required={required} />;
    case "checkbox":
    case "select":
      // The `key` remounts it on a refusal's echo, which a mounted <select> ignores.
      return (
        <Select key={typed} id={id} name={name} defaultValue={typed} required={required}>
          <option value="">—</option>
          {(field.type === "checkbox" ? [{ value: "true", label: "Yes" }, { value: "false", label: "No" }] : offered).map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      );
    case "multiselect":
      return <MultiSelectPicker key={typed} id={id} name={name} label={field.label} options={offered} value={typed ? typed.split(",") : []} />;
    case "number":
      return <Input id={id} name={name} type="number" step="any" defaultValue={typed} required={required} />;
    case "date":
      return <Input id={id} name={name} type="date" defaultValue={typed} required={required} />;
    case "email":
      return <Input id={id} name={name} type="email" defaultValue={typed} required={required} />;
    case "phone":
      return <Input id={id} name={name} type="tel" defaultValue={typed} required={required} />;
    case "url":
      // Not type="url": a bare "acme.com" is a website, which the browser's box refuses.
      return <Input id={id} name={name} inputMode="url" defaultValue={typed} placeholder="https://" required={required} />;
    case "money":
      return (
        <MoneyBoxes key={typed} id={id} name={name} currencies={field.currencies ?? []} amount={typed} currency={typedCurrency} required={required} />
      );
    case "relation":
      // A relation has no box the browser can require: it is checked on save, as a multi-select is.
      return <RelationPicker key={typed} id={id} name={name} label={field.label} target={field.target ?? "company"} value={typed ? { id: typed, name: typed } : null} />;
    default:
      return <Input id={id} name={name} defaultValue={typed} required={required} />;
  }
}

/**
 * A record type's own fields in its create form (Corwin): each active
 * custom field with the box its type takes, two to a row. The action reads
 * them with `customFormValues` and saves them through `setCustomValues` in the
 * record's own transaction, so a refused value saves nothing. `values` is a
 * refused submission's echo, so a reset form fills back in.
 */
export function CustomFieldInputs({
  fields,
  values,
  required = [],
}: {
  fields: readonly CustomField[];
  values?: Record<string, string>;
  /** The keys required now (Corwin): marked, and the browser asks for them. A multi-select is checked on save. */
  required?: readonly string[];
}) {
  if (fields.length === 0) return null;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {fields.map((field) => (
        <Field
          key={field.key}
          label={requiredLabel(field.label, required.includes(field.key))}
          className={field.type === "textarea" ? "sm:col-span-2" : undefined}
        >
          <CustomInput
            field={field}
            typed={values?.[customInputName(field.key)] ?? ""}
            typedCurrency={values?.[`${customInputName(field.key)}.currency`]}
            required={required.includes(field.key)}
          />
        </Field>
      ))}
    </div>
  );
}
