import { z } from "zod/v3";
import { signedInEmail } from "@/lib/ceremony/account";
import { forgetSavedMark } from "@/lib/ceremony/actions";
import { ValidationError } from "@/lib/ceremony/errors";
import { extractMeta, toResponse } from "@/lib/ceremony/http";
import { db } from "@/lib/db/client";

const kindSchema = z.enum(["signature", "initials"]);

/** The signer deletes the signature, or the initials, they saved for later documents. */
export async function DELETE(
  req: Request,
  ctx: { params: Promise<{ token: string; kind: string }> },
) {
  try {
    const { token, kind } = await ctx.params;
    const parsed = kindSchema.safeParse(kind);
    if (!parsed.success) throw new ValidationError("A saved mark is a signature or initials");
    const meta = { ...extractMeta(req), accountEmail: await signedInEmail() };
    return Response.json(await forgetSavedMark(db, token, parsed.data, meta));
  } catch (e) {
    return toResponse(e);
  }
}
