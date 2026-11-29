import { createRequire } from "node:module";
import { pdflibAddPlaceholder } from "@signpdf/placeholder-pdf-lib";
import { SignPdf } from "@signpdf/signpdf";
import { SUBFILTER_ETSI_CADES_DETACHED, Signer } from "@signpdf/utils";
import type { SealSigner } from "./signer";

/**
 * Revision-1 seal assembly (spec §6 steps 5–6): add the invisible
 * ETSI.CAdES.detached placeholder, then let @signpdf/signpdf compute the
 * real ByteRange and embed the CMS produced by the SealSigner seam.
 *
 * pdf-lib import, load-bearing: pdflibAddPlaceholder (CJS) mixes classes
 * from its own `require("pdf-lib")` into the document's context, so the
 * document MUST be created by that same module instance — foreign classes
 * fail pdf-lib's instanceof checks and serialize as garbage. The package
 * override pins `pdf-lib` to the @cantoo fork (2.8.4, same as the rest of
 * the product), and createRequire loads the same CJS build the helper
 * gets. Do NOT change this to an ESM import of "@cantoo/pdf-lib".
 */
const require_ = createRequire(import.meta.url);
const { PDFDocument } = require_("pdf-lib") as typeof import("pdf-lib");

/** CMS max size in bytes; the /Contents hex placeholder is twice this. */
const SIGNATURE_LENGTH = 12288;

/** @signpdf/signpdf accepts only its own Signer class; wrap the seam. */
class SealSignerAdapter extends Signer {
  constructor(private readonly inner: SealSigner) {
    super();
  }

  /** Drops the library's signingTime — the CMS carries none by design. */
  override sign(data: Buffer, _signingTime?: Date): Promise<Buffer> {
    return this.inner.sign(data);
  }
}

/**
 * Seal the stamped+certificate PDF: returns the revision-1 sealed bytes.
 * Saved with classic xref (`useObjectStreams: false`) — the DocTimeStamp
 * incremental appender (Task 6) parses it.
 */
export async function sealPdf(
  pdfWithCertificate: Buffer,
  signer: SealSigner,
  opts: { signingTime: Date },
): Promise<Buffer> {
  const doc = await PDFDocument.load(pdfWithCertificate);
  pdflibAddPlaceholder({
    pdfDoc: doc,
    reason: "Sealed by Corsac Sign",
    // The helper serializes the sig dict immediately, so every PDFString
    // entry must be present (PDFString.of(undefined) breaks) and /M can
    // only be set here — signingTime lands in /M, never in the CMS.
    contactInfo: "",
    name: "Corsac Sign",
    location: "",
    signingTime: opts.signingTime,
    signatureLength: SIGNATURE_LENGTH,
    subFilter: SUBFILTER_ETSI_CADES_DETACHED,
    widgetRect: [0, 0, 0, 0], // invisible widget
  });
  const withPlaceholder = Buffer.from(await doc.save({ useObjectStreams: false }));
  return new SignPdf().sign(withPlaceholder, new SealSignerAdapter(signer));
}
