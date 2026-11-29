import { Field, Input, Select, Textarea } from "@/components/ui";

export interface BrandOption {
  id: string;
  name: string;
}

export interface RuleDefaults {
  name?: string;
  trigger?: string;
  brandId?: string | null;
  conditions?: string;
  actions?: string;
}

/**
 * Shared rule form body for both the create panel and the row editor.
 * Field names match what the server actions read from FormData; a
 * disabled Select (readOnly view) intentionally posts nothing.
 */
export function RuleFields({
  brands,
  triggers,
  defaults,
  readOnly = false,
}: {
  brands: BrandOption[];
  triggers: readonly string[];
  defaults?: RuleDefaults;
  readOnly?: boolean;
}) {
  return (
    <div className="space-y-3">
      <div className="grid gap-3 md:grid-cols-3">
        <Field label="Name">
          <Input
            name="name"
            defaultValue={defaults?.name ?? ""}
            placeholder="Notify owner on hot inbound"
            required
            readOnly={readOnly}
          />
        </Field>
        <Field label="Trigger">
          <Select name="trigger" defaultValue={defaults?.trigger ?? triggers[0]} disabled={readOnly}>
            {triggers.map((trigger) => (
              <option key={trigger} value={trigger}>
                {trigger}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Brand">
          <Select name="brandId" defaultValue={defaults?.brandId ?? ""} disabled={readOnly}>
            <option value="">All brands</option>
            {brands.map((brand) => (
              <option key={brand.id} value={brand.id}>
                {brand.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <Field label="Conditions (JSON)">
          <Textarea
            name="conditions"
            defaultValue={defaults?.conditions ?? "{}"}
            placeholder='{"source": "website"}'
            rows={7}
            readOnly={readOnly}
            className="font-mono text-xs"
          />
        </Field>
        <Field label="Actions (JSON)">
          <Textarea
            name="actions"
            defaultValue={defaults?.actions ?? "[]"}
            placeholder='[{"type": "send_email", "templateSlug": "website-ack"}]'
            rows={7}
            readOnly={readOnly}
            className="font-mono text-xs"
          />
        </Field>
      </div>
    </div>
  );
}
