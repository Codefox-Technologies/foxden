"use server";

import { revalidatePath } from "next/cache";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { setTestMode } from "@/lib/forms/share-settings";

function revalidateShare(formId: string) {
  revalidatePath("/forms");
  revalidatePath(`/forms/${formId}/share`);
  revalidatePath(`/forms/${formId}/build`);
}

/**
 * Turn test mode on or off. In test mode new answers are marked as tests, left out of the counts and
 * deleted every night; answers already given keep the mark they were given with.
 */
export async function setTestModeAction(formId: string, enabled: boolean): Promise<{ error?: string }> {
  const user = await requirePageUser(`/forms/${formId}/share`);
  if (typeof enabled !== "boolean") return { error: "Choose whether the form is in test mode." };
  try {
    // The shared path (MCP's update_share_settings calls it too).
    const outcome = await setTestMode(formId, { type: "user", id: user.id }, enabled);
    if (outcome === "not_found") return { error: "The form could not be found." };
    revalidateShare(formId);
    return {};
  } catch {
    return { error: "Test mode could not be changed. Try again." };
  }
}
