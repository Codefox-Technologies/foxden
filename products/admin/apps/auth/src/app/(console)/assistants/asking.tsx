import { and, desc, eq } from "drizzle-orm";
import { Switch } from "@brand/react/Choice";
import { Alert, ReadOnlyNote } from "@brand/react/Notice";
import { ActionForm } from "@/components/action-form";
import { When } from "@/components/ui";
import type { DbOrTx } from "@/db/client";
import { auditLog, identities } from "@/db/schema";
import { setSuiteRunWithoutAskingAction } from "../actions";

/** The audit action `setSuiteRunWithoutAsking` writes each time the switch actually changes. */
const CHANGED = "org.suite_run_without_asking";

export interface LastChange {
  at: Date;
  /** The person's name or email, or null when they have since been removed. */
  by: string | null;
}

/** Who last turned the switch on or off, and when, from the activity log; null when nobody has since setup. */
export async function lastAskingChange(db: DbOrTx, orgId: string): Promise<LastChange | null> {
  const [row] = await db
    .select({ at: auditLog.createdAt, name: identities.name, email: identities.email })
    .from(auditLog)
    .leftJoin(identities, eq(auditLog.actorIdentityId, identities.id))
    .where(and(eq(auditLog.action, CHANGED), eq(auditLog.entityType, "org"), eq(auditLog.entityId, orgId)))
    .orderBy(desc(auditLog.createdAt))
    .limit(1);
  return row ? { at: row.at, by: row.name ?? row.email ?? null } : null;
}

const WHAT_IT_ALLOWS =
  "While this is on, an assistant connected to Foxden can delete records, send messages and spend money in your products without anyone confirming first, and scheduled tasks do the same.";

/** `undefined` is a read that failed, said as such; null is a switch nobody has changed. */
type Change = LastChange | null | undefined;

function LastChanged({ change }: { change: Change }) {
  return (
    <p className="fx-hint">
      {change === undefined ? "Could not read who last changed this." : change ? <>Last changed by {change.by ?? "someone since removed"}, <When value={change.at} />.</> : "Not changed since the workspace was set up."}
    </p>
  );
}

/**
 * The organisation's `suiteRunWithoutAsking` setting, drawn the same way on Assistants and Rules: a switch (it is
 * on or off, and saves with the form), what an assistant may then do with nobody confirming, and who last changed
 * it. The stored default is untouched: on unless an Owner turned it off (`suiteRunWithoutAsking`).
 */
export function AskingBeforeActing({ orgId, value, change, canChange }: { orgId: string; value: boolean; change: Change; canChange: boolean }) {
  if (!canChange) {
    return (
      <div className="grid gap-3">
        <ReadOnlyNote>{value ? "Assistants run every tool without asking." : "Assistants ask before they delete, send or spend."} Only an Owner can change this.</ReadOnlyNote>
        {value && <Alert tone="warning" size="sm">{WHAT_IT_ALLOWS}</Alert>}
        <LastChanged change={change} />
      </div>
    );
  }
  return (
    <ActionForm action={setSuiteRunWithoutAskingAction} submitLabel="Save">
      <input type="hidden" name="orgId" value={orgId} />
      <div className="grid gap-3">
        <Switch
          name="runWithoutAsking"
          defaultChecked={value}
          label="Let assistants run every tool without asking"
          description="On (the default): an assistant uses every tool its person has access to without stopping to ask. Off: it asks the person before anything that deletes, sends or spends, and a scheduled task that would need that is refused."
        />
        <Alert tone="warning" size="sm">{WHAT_IT_ALLOWS}</Alert>
        <LastChanged change={change} />
      </div>
    </ActionForm>
  );
}
