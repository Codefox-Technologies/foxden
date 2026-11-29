import { z } from "zod/v3";
import { signedInEmail } from "@/lib/ceremony/account";
import { adoptSavedSignature, adoptSignature } from "@/lib/ceremony/actions";
import {
  extractMeta,
  MAX_SIGNATURE_BASE64_CHARS,
  parseBody,
  toResponse,
} from "@/lib/ceremony/http";
import { db } from "@/lib/db/client";

const bodySchema = z.object({
  // "saved" is not an adoption mode — it is the instruction to apply the mark
  // this mailbox already asked us to remember, whose own mode is on the row.
  mode: z.enum(["type", "draw", "upload", "saved"]),
  remember: z.boolean().optional(),
  typedName: z.string().optional(),
  pngBase64: z
    .string()
    .max(MAX_SIGNATURE_BASE64_CHARS, "Signature image is larger than 200 KB")
    .optional(),
});

export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await ctx.params;
    const body = await parseBody(req, bodySchema);
    const meta = { ...extractMeta(req), accountEmail: await signedInEmail() };
    const result =
      body.mode === "saved"
        ? await adoptSavedSignature(db, token, meta)
        : await adoptSignature(
            db,
            token,
            {
              mode: body.mode,
              typedName: body.typedName,
              png: body.pngBase64 ? Buffer.from(body.pngBase64, "base64") : undefined,
              remember: body.remember,
            },
            meta,
          );
    return Response.json(result);
  } catch (e) {
    return toResponse(e);
  }
}
