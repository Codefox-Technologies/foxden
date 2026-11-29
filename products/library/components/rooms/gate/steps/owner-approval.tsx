"use client";

import { Field, Select } from "@/packages/brand/react/controls";
import { Wording, type StepFieldsProps } from "./common";

/**
 * Owner approval (lib/rooms/gate/steps/owner-approval.ts): who decides. The room's owner unless you name
 * someone who can see the room; anyone who manages the room can decide too.
 */
export function OwnerApprovalFields(props: StepFieldsProps) {
  const { config, people, owner } = props;
  const chosen = typeof config?.approverId === "string" ? config.approverId : "";
  return (
    <>
      <Field label="Who decides" hint="They are told when someone asks, and decide on this tab. Anyone who manages the room can decide too.">
        <Select name="approverId" defaultValue={chosen} search={people.length > 8}>
          <option value="">{owner.name} (the room's owner)</option>
          {people.filter((p) => p.id !== owner.id).map((p) => (
            <option key={p.id} value={p.id}>{p.name} ({p.email})</option>
          ))}
        </Select>
      </Field>
      <Wording {...props} />
    </>
  );
}
