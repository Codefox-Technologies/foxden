import { fileToolResult } from "@codefox/shared/mcp/file-result.ts";
import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { HEAD } from "@/lib/brand/head";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { getForm, shareOf } from "@/lib/forms/forms";
import { FORM_REFUSE } from "@/lib/forms/words";
import { qrAddress, qrFile, qrFormat } from "@/lib/links/qr";
import { getShortLink } from "@/lib/pages/links";
import { LINK_REFUSE } from "@/lib/pages/words";
import { READ, refuse, type Tool } from "./kit";

export const QR_REFUSE = {
  one: "Give a link_id or a form_id: one of them.",
} as const;

const getQrCodeTool: Tool = {
  def: {
    name: "get_qr_code",
    title: "Make a QR code for a link or a form",
    description:
      "Make a QR code to print, for a flyer, a poster or a stand: for a short link (link_id, from list_short_links) or a sign-up form (form_id, from list_forms), one of them, " +
      "as an SVG (the default, sharp at any print size) or a 1,024-pixel PNG (format), black on white. A link's code opens " +
      "its shown address and counts openings from it as scans; a form's opens the form. It comes back attached, with the " +
      "address it encodes. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        link_id: { type: "string", description: "A link_id from list_short_links" },
        form_id: { type: "string", description: `A form_id from list_forms (a sign-up form of ${HEAD.name}'s own)` },
        format: { type: "string", enum: ["svg", "png"], description: "svg (default) or png" },
      },
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const linkId = strArg(args.link_id);
    const formId = strArg(args.form_id);
    if ([linkId, formId].filter(Boolean).length !== 1) return refuse(QR_REFUSE.one);
    const db = getDb();
    const format = qrFormat(args.format);
    const base = env().BASE_URL.replace(/\/+$/, "");
    if (linkId) {
      const view = await getShortLink(db, linkId);
      if (!view) return refuse(LINK_REFUSE.notFound(linkId));
      const encodes = qrAddress(view.shortAddress);
      const file = await qrFile(encodes, format, view.link.code);
      return fileToolResult({ bytes: file.bytes, mimeType: file.type, fileName: file.fileName, url: `${base}/links/${linkId}` }, { link_id: linkId, encodes });
    }
    const form = await getForm(db, formId);
    if (!form || form.kind !== "growth") return refuse(FORM_REFUSE.notFound);
    const encodes = shareOf(form).link;
    const file = await qrFile(encodes, format, form.name);
    return fileToolResult({ bytes: file.bytes, mimeType: file.type, fileName: file.fileName, url: `${base}/forms/${formId}` }, { form_id: formId, encodes });
  },
};

export const qrTools: readonly Tool[] = [getQrCodeTool];
