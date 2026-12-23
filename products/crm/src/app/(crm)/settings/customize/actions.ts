"use server";

import { revalidatePath } from "next/cache";
import { db, type DbOrTx } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import type { Tone } from "@/common/tones";
import { createCustomField, updateCustomField, type CustomFieldChange } from "@/modules/custom-fields/service";
import type { CustomEntity } from "@/modules/custom-fields/values";
import { getSettings, setSetting } from "@/modules/settings/registry";
import { fieldOfColumn } from "@/modules/data-model/hidden-fields";
import { CUSTOM_PREFIX } from "@/modules/settings/column-choice";
import type { ListName } from "@/modules/settings/columns";

/**
 * The rules are the service's, so this screen and `create_custom_field` / `update_custom_field` cannot
 * disagree. Admins only.
 */
async function run(write: (tx: DbOrTx, actorUserId: string) => Promise<unknown>): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    await db.transaction((tx) => write(tx, admin.id));
  } catch (err) {
    return actionError(err, "Could not save that.");
  }
  // Every record page, list and report reads the fields.
  revalidatePath("/", "layout");
  return {};
}

export async function createCustomFieldAction(entity: CustomEntity, _prev: ActionState, form: FormData): Promise<ActionState> {
  const options = String(form.get("options") ?? "")
    .split(/[\n,]/)
    .map((line) => line.trim())
    .filter(Boolean);
  const state = await run((tx, actor) =>
    createCustomField(tx, actor, {
      entity,
      label: String(form.get("label") ?? ""),
      type: String(form.get("type") ?? ""),
      options,
      inList: form.get("inList") === "on",
      // The "Links to" choice counts only for a link to a record.
      ...(form.get("type") === "relation" ? { target: String(form.get("target") ?? "") } : {}),
    }),
  );
  return state.error ? state : { notice: "Field added." };
}

export async function updateCustomFieldAction(
  entity: CustomEntity,
  key: string,
  change: Omit<CustomFieldChange, "entity" | "key">,
): Promise<ActionState> {
  return run((tx, actor) => updateCustomField(tx, actor, { entity, key, ...change }));
}

export async function renameCustomFieldAction(entity: CustomEntity, key: string, label: string): Promise<ActionState> {
  return updateCustomFieldAction(entity, key, { label });
}

export async function createCustomOptionAction(
  entity: CustomEntity,
  key: string,
  option: { label: string; value: string; after?: string },
): Promise<ActionState> {
  return updateCustomFieldAction(entity, key, { option: { add: true, label: option.label, ...(option.after ? { after: option.after } : {}) } });
}

export async function updateCustomOptionAction(
  entity: CustomEntity,
  key: string,
  value: string,
  change: { label?: string; tone?: Tone; after?: string | null; archived?: boolean },
): Promise<ActionState> {
  return updateCustomFieldAction(entity, key, { option: { value, ...change } });
}

/**
 * `hidden_fields`, read and written in the one transaction. The registry refuses a field that cannot be
 * hidden, as `set_setting` does.
 */
export async function setFieldHiddenAction(object: string, key: string, hide: boolean): Promise<void> {
  await run(async (tx, actor) => {
    const entry = `${object}.${key}`;
    const rest = (await getSettings(tx)).hiddenFields.filter((e) => e !== entry);
    await setSetting(tx, "hidden_fields", hide ? [...rest, entry] : rest, actor);
  });
}

/**
 * The field's one entry in `required_fields`: "", "always", or the stage it starts at, through
 * `set_setting`'s rules.
 */
export async function setFieldRequiredAction(object: string, key: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  const rule = String(form.get("rule") ?? "");
  return run(async (tx, actor) => {
    const field = `${object}.${key}`;
    const rest = (await getSettings(tx)).requiredFields.filter((e) => e.split("@")[0] !== field);
    await setSetting(tx, "required_fields", rule ? [...rest, rule === "always" ? field : `${field}@${rule}`] : rest, actor);
  });
}

const LIST_ENTITY: Partial<Record<ListName, CustomEntity>> = { leads: "lead", contacts: "contact", companies: "company", partners: "partner", partnerLeads: "partner_lead" };

/**
 * An admin's own field comes off the list (`inList`); a built-in column that shows a hideable field hides
 * that field everywhere (`hidden_fields`); any other column leaves the list for the team
 * (`hidden_columns`).
 */
export async function hideColumnForEveryoneAction(list: ListName, column: string): Promise<ActionState> {
  if (column.startsWith(CUSTOM_PREFIX)) {
    const entity = LIST_ENTITY[list];
    if (!entity) return { error: "That list has no fields of your own." };
    return updateCustomFieldAction(entity, column.slice(CUSTOM_PREFIX.length), { inList: false });
  }
  return run(async (tx, actor) => {
    const settings = await getSettings(tx);
    const field = fieldOfColumn(list, column);
    if (field) await setSetting(tx, "hidden_fields", [...settings.hiddenFields.filter((e) => e !== field), field], actor);
    else await setSetting(tx, "hidden_columns", [...settings.hiddenColumns.filter((e) => e !== `${list}.${column}`), `${list}.${column}`], actor);
  });
}
