import { and, eq, isNotNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { forms, formVersions } from "@/lib/db/schema";
import { coverImageOrigins } from "./cover-origins";
import { headHtmlWithinLimit } from "./stamp";

export async function headPolicyForKey(
  key: string,
): Promise<{ hosts: string[]; hasHeadHtml: boolean; embedOrigins: string[]; imageOrigins: string[] } | null> {
  const [form] = await db
    .select({
      customHeadHtml: forms.customHeadHtml,
      customHeadHosts: forms.customHeadHosts,
      allowedOrigins: forms.allowedOrigins,
      passwordHash: forms.passwordHash,
      definition: formVersions.definition,
    })
    .from(forms)
    .leftJoin(formVersions, eq(formVersions.id, forms.publishedVersionId))
    .where(and(
      eq(forms.key, key),
      isNotNull(forms.publishedVersionId),
    ))
    .limit(1);
  if (!form) return null;
  // A password-protected form loads no head HTML (none of it may run before the gate), but it is still framed by
  // its allowed origins: dropping the whole policy for it left `frame-ancestors 'none'`, so it could not be embedded.
  const gated = form.passwordHash !== null;
  return {
    hosts: gated ? [] : form.customHeadHosts,
    hasHeadHtml: !gated
      && form.customHeadHtml !== null
      && form.customHeadHtml.length > 0
      && headHtmlWithinLimit(form.customHeadHtml),
    // The form's own allowed origins, reused as the set of sites that may FRAME
    // the hosted page. Not a second list, deliberately: a site already trusted
    // to create and save responses through the embed is by definition trusted
    // with this form, and framing it is strictly less privileged than
    // submitting to it. An empty list — every form until somebody sets one —
    // keeps `frame-ancestors 'none'` exactly as it was.
    embedOrigins: form.allowedOrigins,
    imageOrigins: form.definition ? coverImageOrigins(form.definition) : [],
  };
}

export function cspExtras(hosts: string[]): { script: string; connect: string; img: string } {
  const joined = hosts.length > 0 ? ` ${hosts.join(" ")}` : "";
  return { script: joined, connect: joined, img: joined };
}
