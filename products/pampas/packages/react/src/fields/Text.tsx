"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatString, suggestEmail } from "@codefoxai/pampas-core";
import { useAssist } from "../context";
import { countryList, dialCode, flagEmoji } from "./countries";
import { parsePhone, regionFromLocale } from "./phone";
import type { FieldProps } from "./types";
const INPUT: Record<string, { type: string; inputMode?: React.HTMLAttributes<HTMLInputElement>["inputMode"]; autoComplete?: string }> = {
  short_text: { type: "text" }, email: { type: "email", inputMode: "email", autoComplete: "email" }, url: { type: "url", inputMode: "url", autoComplete: "url" },
  phone: { type: "tel", inputMode: "tel", autoComplete: "tel" }, number: { type: "text", inputMode: "decimal" },
};
function numberFormatter(locale: string): Intl.NumberFormat {
  try { return new Intl.NumberFormat(locale); }
  catch { return new Intl.NumberFormat("en"); }
}

function numberParts(locale: string): { decimal: string; group: string } {
  const parts = numberFormatter(locale).formatToParts(12345.6);
  return {
    decimal: parts.find((part) => part.type === "decimal")?.value ?? ".",
    group: parts.find((part) => part.type === "group")?.value ?? ",",
  };
}

export function parseLocaleNumber(raw: string, locale: string): number | null | undefined {
  if (raw.trim() === "") return null;
  const { decimal, group } = numberParts(locale);
  // One "group" separator NOT followed by exactly three digits can't be grouping: it is a
  // decimal typed the other way round ("1,5" on an English form, "1.5" on a German one).
  let text = raw.trim();
  const groups = text.split(group);
  if (group.trim() && !text.includes(decimal) && groups.length === 2 && !/^\d{3}$/.test(groups[1])) text = groups.join(decimal);
  const normalised = text
    .replaceAll(group, "")
    .replace(/[  \s]/g, "")
    .replace(decimal, ".");
  if (normalised === "+" || normalised === "-") return undefined;
  const parsed = Number(normalised);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function NumberField({ field, value, onChange, error, required, id, locale = "en" }: FieldProps) {
  const formatter = useMemo(() => numberFormatter(locale), [locale]);
  // A non-number is kept as typed (a string answer), so validation can say "Enter a number"
  // instead of the field silently snapping back to the last number it held.
  const formatted = typeof value === "number" ? formatter.format(value) : typeof value === "string" ? value : "";
  const [editing, setEditing] = useState<string | null>(null);
  const shown = editing ?? formatted;
  return <input
    id={id}
    className="pf-input"
    aria-invalid={!!error}
    aria-describedby={error ? `${id}-error` : field.hint ? `${id}-hint` : undefined}
    required={required}
    placeholder={field.placeholder}
    autoComplete={field.autocomplete}
    type="text"
    inputMode={(field.inputmode as React.HTMLAttributes<HTMLInputElement>["inputMode"]) ?? "decimal"}
    value={shown}
    onBlur={() => setEditing(null)}
    onChange={(e) => {
      const raw = e.target.value;
      setEditing(raw);
      const parsed = parseLocaleNumber(raw, locale);
      onChange(parsed === undefined ? raw : parsed);
    }}
  />;
}

// An empty national part is NOT an answer: emit {} so `isEmpty` still reads it as blank —
// a picked country alone must never satisfy a required phone field.
function phoneValue(national: string, iso: string, dial: string): Record<string, string> {
  const trimmed = national.trim();
  if (trimmed === "") return {};
  if (trimmed.startsWith("+")) return iso ? { e164: trimmed, country: iso } : { e164: trimmed };
  // No country known yet: keep the digits as typed — validation asks for the full number
  // rather than this guessing a calling code nobody chose.
  if (!dial) return { e164: trimmed };
  return { e164: `+${dial}${trimmed}`, country: iso };
}

// The one component for the string-valued field types (short_text, long_text,
// email, phone, url). Split out from the dispatcher so it can hold hooks — the
// grammar-assist state, the email typo suggestion, and the phone parser — without
// the number early-return sitting in front of them (rules-of-hooks).
function StringField({ field, value, onChange, error, required, id, strings, locale = "en" }: FieldProps) {
  const long = field.type === "long_text";
  const meta = INPUT[field.type] ?? INPUT.short_text;
  const str = typeof value === "string" ? value : typeof value === "number" ? String(value) : value && typeof value === "object" && "e164" in value ? (value as { e164: string }).e164 : "";
  const common = { id, className: "pf-input", "aria-invalid": !!error, "aria-describedby": error ? `${id}-error` : field.hint ? `${id}-hint` : undefined, required, placeholder: field.placeholder, autoComplete: field.autocomplete ?? meta.autoComplete, maxLength: field.validation.maxLength };

  const assist = useAssist();
  // long_text only — see the ASSISTABLE note in the /assist route: a one-line
  // answer is a name or a label, not prose to copy-edit.
  const canAssist = !!assist && long;
  const [assisting, setAssisting] = useState(false);
  const [assistError, setAssistError] = useState(false);
  const undoRef = useRef<string | null>(null); // the pre-fix text, for one-tap undo
  const [canUndo, setCanUndo] = useState(false);

  const [suggestion, setSuggestion] = useState<string | null>(null); // email typo

  // Phone is two controls over ONE value: the picker holds the region, the input holds the
  // national part, and the answer stays the §5 { e164, country } record. The region is
  // derived from the stored answer where the answer knows it (a resumed draft, a prefill),
  // and only falls back to a local override or the form locale — so it never fights the value.
  const [regionOverride, setRegionOverride] = useState<string | null>(null);
  // The browser's region is read after mount (never during render), so server and client
  // render the same markup; a form locale with a region ("en-GB") wins over it.
  const [browserRegion, setBrowserRegion] = useState<string | undefined>(undefined);
  // The named country list is Intl-derived (Intl.DisplayNames + Collator), and a server's ICU
  // can name and sort it differently from the browser's — or not at all. So the first paint
  // (server HTML and hydration alike) carries only the selected option, built from the ISO
  // table alone; the full list arrives after mount. Same markup on both sides, no #418.
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    if (field.type !== "phone") return;
    setMounted(true);
    if (typeof navigator !== "undefined") setBrowserRegion(regionFromLocale(navigator.language));
  }, [field.type]);
  const stored = typeof value === "object" && value !== null && !Array.isArray(value) ? value as { e164?: string; country?: string } : null;
  const region = (stored?.country || regionOverride || regionFromLocale(locale) || browserRegion || "").toUpperCase();
  const dial = region ? dialCode(region) ?? "" : "";
  const national = dial && str.startsWith(`+${dial}`) ? str.slice(dial.length + 1) : str;

  const runAssist = async () => {
    if (!assist || assisting || str.trim() === "") return;
    setAssisting(true); setAssistError(false);
    try {
      const fixed = await assist.fix(str, field.type);
      if (fixed !== str) { undoRef.current = str; setCanUndo(true); onChange(fixed); }
    } catch {
      setAssistError(true);
    } finally {
      setAssisting(false);
    }
  };
  const undo = () => { if (undoRef.current !== null) { onChange(undoRef.current); undoRef.current = null; setCanUndo(false); } };

  const onEmailBlur = () => { const s = suggestEmail(str); setSuggestion(s && s !== str ? s : null); };
  // Enter moves on without a blur, so the typo check runs here too: the first Enter on a
  // likely typo shows the suggestion and stays put; a second Enter goes ahead as typed.
  const onEmailKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter" || e.nativeEvent.isComposing || suggestion) return;
    const s = suggestEmail(str);
    if (s && s !== str) { setSuggestion(s); e.preventDefault(); }
  };
  const onPhoneBlur = () => { void parsePhone(national.trim().startsWith("+") ? national : str, region || undefined).then((p) => { if (p) onChange({ e164: p.e164, country: p.country || region }); }); };

  const setText = (v: string) => {
    if (canUndo) { setCanUndo(false); undoRef.current = null; } // a fresh keystroke retires the undo
    if (assistError) setAssistError(false);
    if (suggestion) setSuggestion(null);
    onChange(field.type === "phone" ? phoneValue(v, region, dial) : v);
  };

  const setRegion = (iso: string) => {
    setRegionOverride(iso);
    const nextDial = dialCode(iso) ?? "";
    onChange(phoneValue(national, iso, nextDial));
  };

  const input = <input {...common} type={meta.type} inputMode={(field.inputmode as typeof meta.inputMode) ?? meta.inputMode}
        value={field.type === "phone" ? national : str} onChange={(e) => setText(e.target.value)}
        onBlur={field.type === "email" ? onEmailBlur : field.type === "phone" ? onPhoneBlur : undefined}
        onKeyDown={field.type === "email" ? onEmailKeyDown : undefined} />;

  const control = long
    ? <textarea {...common} rows={5} value={str} onChange={(e) => setText(e.target.value)} />
    : field.type === "phone"
      ? (
        <div className="pf-phone">
          {/* The country picker is a real <select> laid transparently over the flag + dial
              code: the respondent gets the native dropdown (and its keyboard and
              screen-reader behaviour) while the closed state stays two glyphs wide instead
              of "Algeria +213". Picking a country types the number's region, so a national
              format can be entered without knowing the + code. */}
          <span className="pf-phone-picker">
            <span className="pf-phone-flag" aria-hidden="true">{flagEmoji(region)}</span>
            <span className="pf-phone-dial" aria-hidden="true">{dial ? `+${dial}` : "+"}</span>
            <select className="pf-phone-select" aria-label={strings.phoneCountry}
              value={region} onChange={(e) => setRegion(e.target.value)}>
              {!region && <option value="">{strings.phoneCountry}</option>}
              {mounted
                ? countryList(locale).map((c) => (
                  <option key={c.iso} value={c.iso}>{`${flagEmoji(c.iso)} ${c.name} +${c.dial}`}</option>
                ))
                : region && <option value={region}>{`${flagEmoji(region)} ${region} +${dial}`}</option>}
            </select>
          </span>
          {input}
        </div>
      )
      : input;

  // Fast path: a field with none of the AI/smart helpers renders exactly the bare
  // control it always did — no wrapper, no behavioural change.
  if (!canAssist && field.type !== "email") return control;

  return (
    <div className="pf-text">
      {control}
      {canAssist && (
        <div className="pf-assist">
          <button type="button" className="pf-assist-btn" onClick={runAssist} disabled={assisting || str.trim() === ""} aria-busy={assisting}>
            <span className="pf-assist-spark" aria-hidden="true">{assisting ? "…" : "✨"}</span>
            {assisting ? strings.assistBusy : strings.assistFix}
          </button>
          {canUndo && <button type="button" className="pf-assist-undo" onClick={undo}>{strings.assistUndo}</button>}
          {assistError && <span className="pf-assist-error" role="status">{strings.assistFailed}</span>}
        </div>
      )}
      {field.type === "email" && suggestion && (
        <button type="button" className="pf-suggest" onClick={() => { onChange(suggestion); setSuggestion(null); }}>
          {formatString(strings.emailSuggest, { suggestion })}
        </button>
      )}
    </div>
  );
}

export function TextField(props: FieldProps) {
  if (props.field.type === "number") return <NumberField {...props} />;
  return <StringField {...props} />;
}
