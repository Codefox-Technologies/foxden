import { createRequire } from "node:module";
import { pdflibAddPlaceholder } from "@signpdf/placeholder-pdf-lib";
import { SignPdf } from "@signpdf/signpdf";
import { SUBFILTER_ETSI_CADES_DETACHED, Signer } from "@signpdf/utils";
import type { SealSigner } from "./signer";

/**
 * pdflibAddPlaceholder (CJS) mixes classes from its own `require("pdf-lib")` into the document, so the
 * document must be created by that same module instance: foreign classes fail instanceof and serialize as
 * garbage. The package override pins `pdf-lib` to the @cantoo fork, and createRequire loads the same CJS
 * build. Do NOT change this to an ESM import of "@cantoo/pdf-lib".
 */
const require_ = createRequire(import.meta.url);
const { PDFDocument } = require_("pdf-lib") as typeof import("pdf-lib");

/** In bytes; the /Contents hex placeholder is twice this. */
const SIGNATURE_LENGTH = 12288;

/** @signpdf/signpdf accepts only its own Signer class. */
class SealSignerAdapter extends Signer {
  constructor(private readonly inner: SealSigner) {
    super();
  }

  /** Drops the library's signingTime: the CMS carries none by design. */
  override sign(data: Buffer, _signingTime?: Date): Promise<Buffer> {
    return this.inner.sign(data);
  }
}

/** Classic xref (`useObjectStreams: false`), because the DocTimeStamp appender parses it. */
export async function sealPdf(
  pdfWithCertificate: Buffer,
  signer: SealSigner,
  opts: { signingTime: Date },
): Promise<Buffer> {
  const doc = await PDFDocument.load(pdfWithCertificate);
  pdflibAddPlaceholder({
    pdfDoc: doc,
    reason: "Sealed by Corsac Sign",
    // The helper serializes the sig dict at once, so every PDFString entry must be present and /M can only be set
    // here. signingTime lands in /M, never in the CMS.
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
