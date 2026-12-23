import { and, desc, eq } from "drizzle-orm";
import { Switch } from "@brand/react/Choice";
import { Alert, ReadOnlyNote } from "@brand/react/Notice";
import { ActionForm } from "@/components/action-form";
import { When } from "@/components/ui";
import type { DbOrTx } from "@/db/client";
import { auditLog, identities } from "@/db/schema";
import { setOutsideWaitsAction, setSuiteRunWithoutAskingAction } from "../actions";
import { RUN_WITHOUT_ASKING_LABEL } from "./asking-label";
import { SWIFT_HOLD } from "./swift-hold";

const CHANGED = "org.suite_run_without_asking";

interface LastChange {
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
  "While this is on, an assistant connected to Foxden can delete records, message colleagues and spend money in your products without anyone confirming first, and scheduled tasks do the same.";

const OUTSIDE_LABEL = "Sending outside the company waits for a person";

/** The Owner's switch for `suite-mcp/outside.ts`: on unless somebody turned it off. */
export function SendingOutside({ orgId, value, canChange }: { orgId: string; value: boolean; canChange: boolean }) {
  const what = "On (the default): an email, a signature request, a public link or anything else an assistant would send outside waits until the person it acts for approves it. Off: it goes out at once.";
  if (!canChange) return <ReadOnlyNote>{value ? "What assistants send outside the company waits for a person." : "Assistants send outside the company without asking."} Only an Owner can change this.</ReadOnlyNote>;
  return (
    <ActionForm action={setOutsideWaitsAction} submitLabel="Save">
      <input type="hidden" name="orgId" value={orgId} />
      <Switch name="outsideWaits" defaultChecked={value} label={OUTSIDE_LABEL} description={what} />
    </ActionForm>
  );
}

/** `undefined` is a read that failed, said as such; null is a switch nobody has changed. */
type Change = LastChange | null | undefined;

function LastChanged({ change }: { change: Change }) {
  return (
    <p className="fx-hint">
      {change === undefined ? "Could not read who last changed this." : change ? <>Last changed by {change.by ?? "someone since removed"}, <When value={change.at} />.</> : "Not changed since the workspace was set up."}
    </p>
  );
}

/** On unless an Owner turned it off (`suiteRunWithoutAsking`). */
export function AskingBeforeActing({
  orgId, value, change, canChange,
  swift = false,
}: {
  orgId: string; value: boolean; change: Change; canChange: boolean;
  swift?: boolean;
}) {
  const hold = swift ? <p className="fx-hint">{SWIFT_HOLD}</p> : null;
  if (!canChange) {
    return (
      <div className="grid gap-3">
        <ReadOnlyNote>{value ? "Assistants run every tool without asking." : "Assistants ask before they delete, send or spend."} Only an Owner can change this.</ReadOnlyNote>
        {value && <Alert tone="warning" size="sm">{WHAT_IT_ALLOWS}</Alert>}
        {hold}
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
          label={RUN_WITHOUT_ASKING_LABEL}
          description="On (the default): an assistant uses every tool its person has access to without stopping to ask. Off: it asks the person before anything that deletes, sends or spends, and a scheduled task that would need that is refused."
        />
        <Alert tone="warning" size="sm">{WHAT_IT_ALLOWS}</Alert>
        {hold}
        <LastChanged change={change} />
      </div>
    </ActionForm>
  );
}
