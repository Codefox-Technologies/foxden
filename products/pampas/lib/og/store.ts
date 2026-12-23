import type { FormDefinition } from "@codefoxai/pampas-core";
import { orgName } from "@/lib/config/org";
import { publicFormTitle } from "@/lib/forms/public-payload";
import { ObjectExistsError, deleteObject, putObject } from "@/lib/storage";
import { renderOgImage } from "./render";

/** "v2" images never draw the admin name or "Pampas". Older ones (`og/<formId>.png`) are never read. */
export function ogImageKey(formId: string): string {
  return `og/v2/${formId}.png`;
}

async function renderFormOgImage(form: { name: string }, definition: FormDefinition): Promise<Buffer> {
  return renderOgImage({
    title: publicFormTitle({ form, version: { definition } }),
    theme: definition.theme,
    brand: orgName() || undefined,
  });
}

/** Object storage is write-once, so a republish must replace explicitly (`replace`). */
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
