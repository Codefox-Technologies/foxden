import {
  PDFCheckBox,
  PDFDocument,
  PDFDropdown,
  PDFOptionList,
  PDFRadioGroup,
  PDFRef,
  PDFSignature,
  PDFTextField,
  type PDFField,
  type PDFPage,
} from "@cantoo/pdf-lib";
import { parseFieldOptions, type FieldType } from "@/lib/documents/field-types";
import { pageGeometry, type FracRect } from "@/lib/seal/transform";
import { atLeastDefaultSize, inferType, type FieldCandidate } from "./candidate";
import { clampRect, userRectToFraction } from "./geometry";

/**
 * Source 1 of 3: native PDF form fields (AcroForm widgets).
 *
 * The "our client sent us a fillable PDF" case. Every widget already carries
 * an exact /Rect in user space and a field name, so this source needs no
 * guessing at all — it is the highest-precedence detector.
 *
 * Widget → page is resolved by walking each page's /Annots and matching
 * refs: a field's widgets can sit on any page, and PDFField gives no page
 * back-pointer.
 */

/** Field types with no Corsac equivalent are reported, not silently dropped. */
export interface AcroFormResult {
  candidates: FieldCandidate[];
  /**
   * Names of widgets we understood but cannot represent: multi-select lists,
   * and choice fields whose options Corsac would refuse (none, over 50, over
   * 100 characters).
   */
  skipped: string[];
}

/**
 * A text widget's type comes from its name — "Date_2", "signer_email" — and
 * falls back to a plain text field. Signature and checkbox widgets are
 * unambiguous from their class.
 */
function typeForField(field: PDFField): FieldType | null {
  if (field instanceof PDFSignature) return "signature";
  if (field instanceof PDFCheckBox) return "checkbox";
  if (field instanceof PDFTextField) {
    // Field names are usually snake/camel — split them into words first so
    // "signer_email" and "DateSigned" reach the same matcher a label would.
    const words = field.getName().replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_\-.]+/g, " ");
    return inferType(words) ?? "text";
  }
  if (field instanceof PDFDropdown) return "dropdown";
  if (field instanceof PDFRadioGroup) return "radio";
  // A single-select list box is a dropdown that happens to be drawn open; a
  // multi-select one has no single value to record.
  if (field instanceof PDFOptionList && !field.isMultiselect()) return "dropdown";
  return null;
}

/**
 * The choices of a choice field, trimmed, blanks dropped and repeats folded
 * (a PDF may list one export value twice), then held to the same rules as a
 * hand-built list. Null when nothing valid is left: the field is reported as
 * skipped rather than placed with a list the service would refuse.
 */
function optionsOf(field: PDFField): string[] | undefined {
  if (
    !(field instanceof PDFDropdown || field instanceof PDFRadioGroup || field instanceof PDFOptionList)
  )
    return undefined;
  const raw = [...new Set(field.getOptions().map((o) => o.trim()).filter(Boolean))];
  const parsed = parseFieldOptions(raw);
  return parsed.ok ? parsed.options : undefined;
}

function unionRect(a: FracRect, b: FracRect): FracRect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    w: Math.max(a.x + a.w, b.x + b.w) - x,
    h: Math.max(a.y + a.h, b.y + b.h) - y,
  };
}

/** Map of every annotation ref on the document → its 1-based page number. */
function annotPageIndex(pages: PDFPage[]): Map<string, number> {
  const byRef = new Map<string, number>();
  pages.forEach((page, i) => {
    const annots = page.node.Annots();
    if (!annots) return;
    for (const entry of annots.asArray()) {
      if (entry instanceof PDFRef) byRef.set(entry.toString(), i + 1);
    }
  });
  return byRef;
}

export function detectAcroFormFields(doc: PDFDocument): AcroFormResult {
  const candidates: FieldCandidate[] = [];
  const skipped: string[] = [];

  let form;
  try {
    form = doc.getForm();
  } catch {
    return { candidates, skipped }; // no AcroForm, or one we cannot parse
  }

  const pages = doc.getPages();
  const pageOf = annotPageIndex(pages);
  const geoCache = new Map<number, ReturnType<typeof pageGeometry>>();

  for (const field of form.getFields()) {
    const type = typeForField(field);
    if (!type) {
      skipped.push(field.getName());
      continue;
    }
    const options = type === "dropdown" || type === "radio" ? optionsOf(field) : undefined;
    if ((type === "dropdown" || type === "radio") && !options) {
      skipped.push(field.getName());
      continue;
    }
    // A radio group is one Corsac field, not one per button: the box is the
    // union of its widgets on the first page that has any.
    let groupPage: number | undefined;
    let groupRect: FracRect | undefined;
    const emit = (page: number, rect: FracRect) =>
      candidates.push({
        type,
        page,
        rect,
        ...(options ? { options } : {}),
        // A read-only widget becomes an ordinary optional field: Corsac's
        // read-only requires a prefill value, which a blank widget has not
        // got, and inventing one would put words in the signer's mouth.
        required: field.isRequired() && !field.isReadOnly(),
        label: field.getName() || null,
        role: null,
        source: "acroform",
      });
    for (const widget of field.acroField.getWidgets()) {
      const ref = widget.dict.context.getObjectRef(widget.dict);
      const page = ref ? pageOf.get(ref.toString()) : undefined;
      if (!page) continue; // orphan widget, on no page — nothing to place

      let geo = geoCache.get(page);
      if (!geo) {
        try {
          geo = pageGeometry(pages[page - 1]);
        } catch {
          continue; // unsupported rotation — transform.ts refuses, so do we
        }
        geoCache.set(page, geo);
      }

      const r = widget.getRectangle();
      // /Rect corners may be stored in either order; normalise to positive.
      const rect = clampRect(
        userRectToFraction(geo, {
          x: Math.min(r.x, r.x + r.width),
          y: Math.min(r.y, r.y + r.height),
          w: Math.abs(r.width),
          h: Math.abs(r.height),
        }),
      );
      if (!rect) continue; // degenerate or fully off-page widget

      if (type === "radio") {
        groupPage ??= page;
        if (page === groupPage) groupRect = groupRect ? unionRect(groupRect, rect) : rect;
        continue;
      }
      emit(page, rect);
    }
    if (type === "radio" && groupPage && groupRect) {
      // The buttons are a few points wide: grow the group to a box that can
      // draw its options, as a tag or a label is grown.
      const box = clampRect(atLeastDefaultSize("radio", groupRect));
      if (box) emit(groupPage, box);
    }
  }
  return { candidates, skipped };
}
