import { and, eq, isNotNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { forms, formVersions } from "@/lib/db/schema";
import { growthForms } from "@/lib/db/schema";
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
      growthOrigins: growthForms.origins,
      passwordHash: forms.passwordHash,
      definition: formVersions.definition,
    })
    .from(forms)
    .leftJoin(formVersions, eq(formVersions.id, forms.publishedVersionId))
    .leftJoin(growthForms, eq(growthForms.formId, forms.id))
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
    // The form's allowed origins are also the sites that may frame the hosted page. Not a second list, deliberately:
    // framing is less privileged than submitting. An empty list keeps `frame-ancestors 'none'`.
    embedOrigins: [...new Set([
      ...form.allowedOrigins,
      ...(form.growthOrigins ?? []),
    ])],
    imageOrigins: form.definition ? coverImageOrigins(form.definition) : [],
  };
}

export function cspExtras(hosts: string[]): { script: string; connect: string; img: string } {
  const joined = hosts.length > 0 ? ` ${hosts.join(" ")}` : "";
  return { script: joined, connect: joined, img: joined };
}
