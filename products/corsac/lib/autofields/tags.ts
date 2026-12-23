import {
  FIELD_TYPES,
  isChoiceType,
  parseFieldOptions,
  type FieldType,
} from "@/lib/documents/field-types";
import { atLeastDefaultSize, inferType, type FieldCandidate } from "./candidate";
import { clampRect, viewportRectToFraction } from "./geometry";
import { spanRect, type PageText } from "./text";

/**
 * Tags the author typed: {{Signature;role=Buyer;type=signature}}, {{Date signed;type=date;optional}}. The
 * first segment without an `=` is the label, read for the type when `type=` is absent. The box starts at the
 * tag's size and only grows.
 * The tag is not stripped from the PDF: `documents.source_sha256`, the custody chain and the verifier are
 * built on the uploaded bytes.
 */

/** No nested braces; length-capped so a stray `{{` cannot run away. */
const TAG_RE = /\{\{([^{}]{1,200})\}\}/g;

interface ParsedTag {
  type: FieldType;
  label: string | null;
  role: string | null;
  required: boolean;
  /** Dropdown and radio tags only: `options=Yes|No|Maybe`. */
  options?: string[];
}

/** Null when it names no usable type: an unrecognised `{{...}}` is left alone, never guessed at. */
function parseTag(inner: string): ParsedTag | null {
  const segments = inner.split(";").map((s) => s.trim()).filter(Boolean);
  if (segments.length === 0) return null;

  let label: string | null = null;
  let role: string | null = null;
  let type: FieldType | null = null;
  let required: boolean | null = null;
  let optionsRaw: string | null = null;

  for (const seg of segments) {
    const eq = seg.indexOf("=");
    if (eq < 0) {
      const bare = seg.toLowerCase();
      if (bare === "optional") required = false;
      else if (bare === "required") required = true;
      else if (label === null) label = seg;
      continue;
    }
    const key = seg.slice(0, eq).trim().toLowerCase();
    const value = seg.slice(eq + 1).trim();
    if (key === "type") {
      const t = value.toLowerCase();
      if ((FIELD_TYPES as readonly string[]).includes(t)) type = t as FieldType;
    } else if (key === "role") {
      role = value || null;
    } else if (key === "label") {
      label = value || null;
    } else if (key === "required") {
      required = value.toLowerCase() !== "false";
    } else if (key === "options") {
      optionsRaw = value;
    }
  }

  const resolved = type ?? (label ? inferType(label) : null);
  if (!resolved) return null;
  // A choice tag without a usable list places nothing: addField would refuse it and fail the whole run.
  let options: string[] | undefined;
  if (isChoiceType(resolved)) {
    const parsed = parseFieldOptions(optionsRaw?.split("|") ?? []);
    if (!parsed.ok) return null;
    options = parsed.options;
  }
  return {
    type: resolved,
    ...(options ? { options } : {}),
    label,
    role,
    // Checkboxes default to optional: a forced tick is not consent.
    required: required ?? resolved !== "checkbox",
  };
}

export function detectTagFields(pages: PageText[]): FieldCandidate[] {
  const candidates: FieldCandidate[] = [];
  for (const page of pages) {
    for (const line of page.lines) {
      TAG_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = TAG_RE.exec(line.text)) !== null) {
        const parsed = parseTag(m[1]);
        if (!parsed) continue;
        const box = spanRect(line, m.index, m.index + m[0].length);
        if (!box) continue;
        const rect = clampRect(
          atLeastDefaultSize(
            parsed.type,
            viewportRectToFraction(page.vw, page.vh, box),
          ),
        );
        if (!rect) continue;
        candidates.push({
          type: parsed.type,
          page: page.page,
          rect,
          required: parsed.required,
          label: parsed.label,
          ...(parsed.options ? { options: parsed.options } : {}),
          role: parsed.role,
          source: "tag",
        });
      }
    }
  }
  return candidates;
}
