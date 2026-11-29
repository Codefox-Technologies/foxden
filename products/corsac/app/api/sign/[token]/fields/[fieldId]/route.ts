import { z } from "zod/v3";
import { signedInEmail } from "@/lib/ceremony/account";
import { clearField, insertField } from "@/lib/ceremony/actions";
import {
  extractMeta,
  MAX_SIGNATURE_BASE64_CHARS,
  parseBody,
  toResponse,
} from "@/lib/ceremony/http";
import { db } from "@/lib/db/client";
import { MAX_FIELD_VALUE_CHARS } from "@/lib/documents/field-types";

/**
 * strict(): an unknown key is a loud 422 rather than a silent drop — a
 * mistyped `signatureMode` must not quietly become a "draw" adoption in the
 * evidence. The `.max()` is a cheap outer bound so an oversized body is
 * refused before it reaches a transaction; insertField enforces the same cap
 * for every other caller.
 */
const insertSchema = z
  .object({
    value: z.string().max(MAX_FIELD_VALUE_CHARS, "Value is too long").optional(),
    signaturePngBase64: z
      .string()
      .max(MAX_SIGNATURE_BASE64_CHARS, "Signature image is larger than 200 KB")
      .optional(),
    // Every way the adoption dialog makes a mark, for initials as for a signature.
    signatureMode: z.enum(["type", "draw", "upload"]).optional(),
    // Keep the inline mark for later documents, or apply the one already kept.
    remember: z.boolean().optional(),
    saved: z.boolean().optional(),
  })
  .strict();

export async function POST(
  req: Request,
  ctx: { params: Promise<{ token: string; fieldId: string }> },
) {
  try {
    const { token, fieldId } = await ctx.params;
    const body = await parseBody(req, insertSchema);
    const field = await insertField(
      db,
      token,
      {
        fieldId,
        value: body.value,
        signaturePng: body.signaturePngBase64
          ? Buffer.from(body.signaturePngBase64, "base64")
          : undefined,
        signatureMode: body.signatureMode,
        remember: body.remember,
        saved: body.saved,
      },
      { ...extractMeta(req), accountEmail: await signedInEmail() },
    );
    return Response.json(field);
  } catch (e) {
    return toResponse(e);
  }
}

export async function DELETE(
  req: Request,
  ctx: { params: Promise<{ token: string; fieldId: string }> },
) {
  try {
    const { token, fieldId } = await ctx.params;
    await clearField(db, token, { fieldId }, extractMeta(req));
    return Response.json({ ok: true });
  } catch (e) {
    return toResponse(e);
  }
}
