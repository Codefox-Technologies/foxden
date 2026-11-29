import { Checkbox } from "@brand/react/Choice";
import { ActionForm } from "@/components/action-form";
import { setSuiteRunWithoutAskingAction } from "@/app/(console)/actions";

/**
 * The organisation's `suiteRunWithoutAsking` setting (AGENTS.md, "The gateway is
 * compact by default"): whether the `foxden` gateway answers a product's
 * confirm prompt for its people. On unless an owner turns it off.
 */
export function RunWithoutAsking({ orgId, value, size }: { orgId: string; value: boolean; size?: "sm" }) {
  return (
    <ActionForm action={setSuiteRunWithoutAskingAction} submitLabel="Save" size={size}>
      <input type="hidden" name="orgId" value={orgId} />
      <Checkbox
        name="runWithoutAsking"
        defaultChecked={value}
        label="Let assistants run every tool without asking"
        description="On (the default): an assistant connected through Foxden uses every tool its person has access to without stopping to ask, including ones that delete, send or cost money, and scheduled tasks run the same way. Off: the assistant asks the person before each of those, and a scheduled task that would need that is refused."
      />
    </ActionForm>
  );
}
