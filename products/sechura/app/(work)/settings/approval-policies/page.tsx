import { SettingsPage } from "@/components/config/SettingsPage";
import { requirePageActor } from "@/lib/auth/page";
import { listApprovalPolicies } from "@/lib/cfg/read";
import { policyEditorData } from "@/lib/cfg/policy-editor";
import { isDomainError } from "@/lib/core/errors";
import { withReadSnapshot } from "@/lib/db/tx";
import { EmptyState } from "@/packages/brand/react/feedback";
import { LifecycleButton } from "../ConfigForm";
import { Policies } from "./Policies";
import { List, ListItem } from "@/packages/brand/react/List";

export const dynamic = "force-dynamic";
export const metadata = { title: "Approval policies" };

/**
 * Open requests keep the version they started on, and a private board's automations keep the version its owner
 * approved.
 */
export default async function ApprovalPoliciesPage() {
  const actor = await requirePageActor("/settings/approval-policies");
  const loaded = await withReadSnapshot(async (tx) => ({
    policies: await listApprovalPolicies(tx, actor, { includeArchived: true }),
    data: await policyEditorData(tx, actor),
  })).catch((e) => { if (isDomainError(e) && e.code === "forbidden") return null; throw e; });
  if (!loaded) return <SettingsPage className="sx-cfg" title="Approval policies"><EmptyState title="Only a manager can see this page" hint="Ask a manager if something here needs to change." /></SettingsPage>;
  const { policies, data } = loaded;
  const live = policies.filter((p) => !p.archived);
  const archived = policies.filter((p) => p.archived);
  return (
    <SettingsPage className="sx-cfg" title="Approval policies"
        description="Who approves a record, in which steps, and what happens when nobody does. An automation asks for one with its “Ask for approval” step.">
      {live.length === 0 && <EmptyState title="No approval policies yet" hint={data.types.length ? "Make the first one: say who approves, and in what order." : "There are no record types yet: make a board first."} />}
      <Policies policies={live} data={data} />
      {archived.length > 0 && (
        <section aria-label="Archived approval policies" className="sx-archived">
          <h2>Archived</h2>
          <List className="sx-cfg-list">{archived.map((p) => <ListItem key={p.id} title={p.name} sub={p.objectTypeName} trail={<LifecycleButton op="restore_approval_policy" keyName={p.key} label="Restore" />} />)}</List>
        </section>
      )}
    </SettingsPage>
  );
}
