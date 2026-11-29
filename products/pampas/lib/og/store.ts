import type { FormDefinition } from "@codefoxai/pampas-core";
import { orgName } from "@/lib/config/org";
import { publicFormTitle } from "@/lib/forms/public-payload";
import { ObjectExistsError, deleteObject, putObject } from "@/lib/storage";
import { renderOgImage } from "./render";

/**
 * Where a form's share image is stored. The "v2" generation draws the public title and the operator, never the
 * admin name or "Pampas"; images stored before it (`og/<formId>.png`) are simply never read again, and the share
 * route draws a v2 one the first time it is asked, so no form has to be republished to lose the old look.
 */
export function ogImageKey(formId: string): string {
  return `og/v2/${formId}.png`;
}

export async function renderFormOgImage(form: { name: string }, definition: FormDefinition): Promise<Buffer> {
  return renderOgImage({
    title: publicFormTitle({ form, version: { definition } }),
    theme: definition.theme,
    brand: orgName() || undefined,
  });
}

/**
 * Draw and store a form's share image. Object storage is deliberately write-once, so a republish replaces it
 * explicitly (`replace`); a first draw that loses a race to another request keeps the winner's identical image.
 */
export async function storeFormOgImage(
  formId: string,
  form: { name: string },
  definition: FormDefinition,
  opts: { replace: boolean },
): Promise<Buffer> {
  const image = await renderFormOgImage(form, definition);
  const key = ogImageKey(formId);
  if (opts.replace) await deleteObject(key);
  try {
    await putObject(key, image);
  } catch (error) {
    if (!(error instanceof ObjectExistsError)) throw error;
  }
  return image;
}
