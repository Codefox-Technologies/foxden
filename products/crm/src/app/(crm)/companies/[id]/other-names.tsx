import { ActionForm } from "@/components/action-form";
import { ModalFooter } from "@/components/modal";
import { Popup } from "@/components/popup";
import { Field, Input } from "@/components/ui";
import { RowActions } from "@brand/react/RowActions";
import { addAliasAction, removeAliasAction } from "../matching-actions";

/** So an import, a call or a form that uses one finds the company. A manager's. */
export function OtherNames({ companyId, name, aliases }: { companyId: string; name: string; aliases: readonly string[] }) {
  return (
    <Popup
      size="default"
      label={aliases.length > 0 ? `Other names (${aliases.length})` : "Other names"}
      title={`Other names for ${name}`}
      description="Names the automatic matching misses. A record that arrives under one of these joins this company."
    >
      {aliases.length > 0 ? (
        <ul className="mb-4 divide-y divide-border/60">
          {aliases.map((alias) => (
            <li key={alias} className="flex items-center justify-between gap-3 py-2 text-sm">
              <span className="min-w-0 truncate">{alias}</span>
              <RowActions
                label={`Actions for ${alias}`}
                actions={[
                  {
                    label: "Remove name",
                    tone: "danger",
                    run: removeAliasAction.bind(null, alias, companyId),
                    confirm: { title: `Remove “${alias}”?`, message: `Matching stops treating it as ${name}. You can add it again.`, confirmLabel: "Remove" },
                  },
                ]}
              />
            </li>
          ))}
        </ul>
      ) : null}
      <ActionForm action={addAliasAction} className="space-y-4">
        <input type="hidden" name="companyId" value={companyId} />
        <Field label="Another name">
          <Input name="alias" required placeholder="Big Blue" />
        </Field>
        <ModalFooter label="Add name" />
      </ActionForm>
    </Popup>
  );
}
