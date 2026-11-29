import { ActionForm } from "@/components/action-form";
import { ModalFooter } from "@/components/modal";
import { Popup } from "@/components/popup";
import { Field, Select } from "@/components/ui";
import type { ListedField } from "@/modules/data-model/service";
import { setFieldRequiredAction } from "../actions";

/** A stage a rule can start at: a lead stage's slug or an opportunity stage's id, and its name. */
export interface RuleStage {
  value: string;
  label: string;
}

/** What a field's rule reads as in the Required column. */
function ruleText(required: ListedField["required"]): string {
  if (!required) return "No";
  return required.from ? `From ${required.stage ?? required.from} on` : "Always";
}

/**
 * Customize's Required (Corwin): no, always, or from a stage on for a
 * lead or an opportunity, in a popup per field, saved into `required_fields`
 * as `set_setting` writes it. A hidden or archived field says why it cannot be.
 */
export function RequiredControl({
  object,
  field,
  stages,
  admin,
  hidden = false,
}: {
  object: string;
  field: Pick<ListedField, "key" | "label" | "required">;
  /** Empty for contacts and companies, which have no stages. */
  stages: readonly RuleStage[];
  admin: boolean;
  /** Hidden or archived: nobody could fill it in. */
  hidden?: boolean;
}) {
  const now = ruleText(field.required);
  if (hidden) return <span title="Show it first to require it.">No (hidden)</span>;
  if (!admin) return <span>{now}</span>;
  const current = field.required ? (field.required.from ?? "always") : "";
  return (
    <span className="flex items-center gap-2 max-sm:inline-flex">
      <span>{now}</span>
      <Popup
        variant="link"
        label="Change"
        ariaLabel={`Change whether ${field.label} is required`}
        title={`${field.label}: required?`}
        description="A required field must be filled in everywhere it can be written; records already missing it are left alone."
      >
        <ActionForm action={setFieldRequiredAction.bind(null, object, field.key)} closeDialogOnSuccess messageAt="end" className="space-y-4">
          <Field label="Required">
            <Select name="rule" defaultValue={current}>
              <option value="">Not required</option>
              <option value="always">Always</option>
              {stages.map((s) => (
                <option key={s.value} value={s.value}>
                  {`From ${s.label} on`}
                </option>
              ))}
            </Select>
          </Field>
          <ModalFooter label="Save" />
        </ActionForm>
      </Popup>
    </span>
  );
}
