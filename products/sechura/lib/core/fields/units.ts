import { isStorableText } from "../storable";
import type { NumberUnit } from "../types";

/**
 * A unit is configuration, never part of the value: the value stays a plain number everywhere it is
 * filtered, sorted, computed or exported. Client-safe.
 */
export const UNIT_MAX = 12;

/** Null when it can be used. `raw` is what an operation carries (null clears it). */
export function unitProblem(raw: unknown): string | null {
  if (raw === null) return null;
  const u = raw as Partial<NumberUnit> | undefined;
  if (!u || typeof u !== "object" || Array.isArray(u)) return "A unit is its text and whether it goes before or after the number.";
  if (typeof u.text !== "string" || !u.text.trim() || u.text.trim().length > UNIT_MAX) return `A unit is 1 to ${UNIT_MAX} characters.`;
  if (!isStorableText(u.text) || /[\d\r\n\t]/.test(u.text)) return "A unit can't hold digits or line breaks.";
  if (u.at !== "prefix" && u.at !== "suffix") return "A unit goes before (prefix) or after (suffix) the number.";
  if (Object.keys(u).some((k) => k !== "text" && k !== "at")) return "A unit is only its text and where it goes.";
  return null;
}

export const normaliseUnit = (u: NumberUnit): NumberUnit => ({ text: u.text.trim(), at: u.at });

/** A word sits a space away from the number ("12 hrs"); a symbol sits against it ("£12", "12%"). */
export function withUnit(text: string, unit: NumberUnit | null | undefined): string {
  if (!unit || !text) return text;
  const wordy = /[\p{L}]/u.test(unit.at === "prefix" ? unit.text.slice(-1) : unit.text.slice(0, 1));
  const gap = wordy ? " " : "";
  return unit.at === "prefix" ? `${unit.text}${gap}${text}` : `${text}${gap}${unit.text}`;
}

/** "Weight (kg)", so an export's values stay numbers a spreadsheet adds up. */
export const headingWithUnit = (name: string, unit: NumberUnit | null | undefined) => (unit ? `${name} (${unit.text})` : name);

export function stripUnit(text: string, unit: NumberUnit | null | undefined): string {
  if (!unit) return text;
  const t = text.trim();
  const u = unit.text.toLowerCase();
  const low = t.toLowerCase();
  if (unit.at === "prefix" && low.startsWith(u)) return t.slice(u.length).trim();
  if (unit.at === "suffix" && low.endsWith(u)) return t.slice(0, t.length - u.length).trim();
  return t;
}

/**
 * "1,234.50", "1.234,50" and "£1,234.50" are all "1234.50", and "12,50" is "12.50". The later of a comma
 * and a point is the decimal mark, and so is a comma alone unless it parts thousands ("1,234"). What isn't
 * a number stays one no `Number` reads.
 */
export function plainNumber(text: string): string {
  const t = text.replace(/[\p{Sc}%]/gu, "").trim().replace(/\s(?=\d{3}(?!\d))/g, "");
  const comma = t.lastIndexOf(","), point = t.lastIndexOf(".");
  const decimalComma = comma > point && (point >= 0 || !/^[+-]?[1-9]\d{0,2}(,\d{2,3})*,\d{3}$/.test(t));
  return decimalComma ? t.replace(/\./g, "").replace(",", ".") : t.replace(/,/g, "");
}

/** NaN when it isn't one. Every place a person types a number reads it here. */
export function readNumber(text: string): number {
  const t = plainNumber(text);
  return /\d/.test(t) ? Number(t) : NaN;
}
