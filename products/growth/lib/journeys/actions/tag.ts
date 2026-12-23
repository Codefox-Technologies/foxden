import { tagContactsTx } from "@/lib/audience/contacts";
import type { TagStep } from "../definition";
import type { ActionModule } from "./index";

/**
 * No activity entry per person, and the contact's "changed by a tool" is left as it is: the change is the released
 * journey's.
 */
export const tagAction: ActionModule<TagStep> = {
  async run(tx, e, step) {
    const { changed, full } = await tagContactsTx(tx, [e.contactId], step.tags, { untag: step.remove });
    if (changed.length) return { outcome: "done" };
    if (full.length) return { outcome: "skipped", detail: "tags_full" };
    return { outcome: "unchanged" };
  },
};
