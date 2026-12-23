import { z } from "zod/v4";
import type { FieldDef } from "@/lib/core/types";
import { type AiColumnTask, type AiExtractType, type AiOutput } from "../contract";
import { EXTRACT_TEXT_MAX_CHARS, SUMMARY_MAX_CHARS } from "./define";

/**
 * The limits are the contract, checked on every answer. They are written as refinements, so the JSON
 * Schema the provider sees holds only what structured outputs accept: never rely on the provider to
 * enforce them.
 */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// Year 0000 is a JavaScript date but not a Postgres one: from 0001.
const realDate = (s: string) => DATE_RE.test(s) && !s.startsWith("0000") && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
// Control, zero-width and bidi characters, which no address, number or date holds (a NUL can't even be
// stored).
const CONTROL = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/;
const plain = (s: string) => !CONTROL.test(s);
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const PHONE_RE = /^\+?[0-9 ()./-]{3,32}$/;
const webUrl = (s: string) => { try { const u = new URL(s); return (u.protocol === "https:" || u.protocol === "http:") && s.length <= 2_000; } catch { return false; } };

export interface SchemaInput { task: AiColumnTask; extract?: AiExtractType; labels: string[]; candidateCodes: string[] }

/** The schema for one column, given its live labels and the candidates offered this time. */
export function aiColumnOutput(s: SchemaInput): AiOutput<{ value: unknown }> {
  const enumOf = (xs: string[]) => z.enum(xs as [string, ...string[]]).nullable();
  let value: z.ZodType;
  switch (s.task) {
    case "summarise": value = z.string().refine((x) => x.length <= SUMMARY_MAX_CHARS, "too long").nullable(); break;
    case "classify": value = enumOf(s.labels); break;
    case "suggest_assignee": value = s.candidateCodes.length ? enumOf(s.candidateCodes) : z.null(); break;
    case "extract":
      switch (s.extract) {
        // A number the column can hold exactly (1e300 rounds to Infinity).
        case "number": value = z.number().refine((x) => Number.isFinite(x) && Math.abs(x) <= Number.MAX_SAFE_INTEGER, "not a number we keep").nullable(); break;
        case "date": value = z.string().refine(realDate, "not a date").nullable(); break;
        case "email": value = z.string().refine((x) => plain(x) && EMAIL_RE.test(x.trim()) && x.length <= 320, "not an email").nullable(); break;
        case "phone": value = z.string().refine((x) => plain(x) && PHONE_RE.test(x.trim()), "not a phone number").nullable(); break;
        case "url": value = z.string().refine((x) => plain(x) && webUrl(x.trim()), "not a web address").nullable(); break;
        case "label": value = enumOf(s.labels); break;
        default: value = z.string().refine((x) => x.length <= EXTRACT_TEXT_MAX_CHARS, "too long").nullable();
      }
  }
  return { name: `ai_column_${s.task}`, schema: z.strictObject({ value }) as z.ZodType<{ value: unknown }> };
}

export function outputFor(f: Pick<FieldDef, "options">, candidateCodes: string[]): AiOutput<{ value: unknown }> {
  const ai = f.options.ai!;
  return aiColumnOutput({ task: ai.task, extract: ai.extract, labels: (f.options.choices ?? []).filter((c) => !c.archived).map((c) => c.label), candidateCodes });
}
