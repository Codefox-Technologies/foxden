import { env } from "@/lib/config/env";
import { PART_WORDS, waitingFormChanges, type PublicFormPart } from "@/lib/forms/held-changes";
import { FORM_ASK_COPY, waitingNewForms } from "@/lib/forms/switched-off";
import type { OutwardSource } from "../types";

/**
 * A tool's new form, made switched off while the hold is on, and a tool's change to what a live form's visitors read.
 * Anyone who can use Growth decides either; an agent never does.
 */
export const formSource: OutwardSource = {
  kind: "form",
  async waiting(dbx, viewer) {
    const host = new URL(env().BASE_URL).host;
    const decide = viewer.kind !== "agent";
    const made = (await waitingNewForms(dbx)).map(({ form, askedByName, askedByAgent }) => ({
      kind: "form" as const,
      id: form.id,
      title: form.name,
      detail: form.title,
      href: `/forms/${form.id}`,
      asks: FORM_ASK_COPY.asks,
      askedBy: form.askedBy ? { id: form.askedBy, name: askedByName ?? "An agent", agent: askedByAgent } : null,
      askedAt: form.askedAt!,
      askedFor: null,
      note: form.askNote,
      where: `${host}/s/${form.publicKey}, and every page that shows it`,
      decide,
    }));
    const changes = (await waitingFormChanges(dbx)).map(({ change, form, askedByName, askedByAgent }) => ({
      kind: "form" as const,
      id: form.id,
      title: form.name,
      detail: change.fields.map((f) => PART_WORDS[f as PublicFormPart] ?? f).join(", "),
      href: `/forms/${form.id}`,
      asks: "Change what visitors read",
      askedBy: change.askedBy ? { id: change.askedBy, name: askedByName ?? "An agent", agent: askedByAgent } : null,
      askedAt: change.askedAt,
      askedFor: null,
      note: change.askNote,
      where: `${host}/s/${form.publicKey}, and every page that shows it`,
      decide,
    }));
    return [...made, ...changes];
  },
};
