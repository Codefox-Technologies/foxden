import type { AppId } from "@codefox/shared/contracts/events.ts";
import Link from "next/link";
import { SubHead } from "@brand/react/Card";
import { Checkbox } from "@brand/react/Choice";
import { Chip, buttonClass } from "@brand/react/controls";
import { Alert } from "@brand/react/Notice";
import { LocalTime } from "@brand/react/LocalTime";
import { setIdentityStatusAction } from "@/app/(console)/actions";
import { ActionForm } from "@/components/action-form";
import type { PersonListRow } from "@/components/people-table";
import { PersonAccess } from "@/components/person-access";
import { Disclosure } from "@/components/ui";
import { levelLabel } from "@/lib/access-words";
import { productName } from "@/lib/workspace-products";

export function PersonRecord({
  person,
  canWrite,
  availableApps,
  viewerId,
  taken = [],
  onlyManagerOf = [],
  earlier = [],
  give,
}: {
  person: PersonListRow;
  canWrite: boolean;
  availableApps: readonly AppId[];
  /** Their own record offers no Suspend (the server refuses it). */
  give?: string;
  viewerId: string | null;
  taken?: ReadonlyArray<{ app: AppId; role: string }>;
  onlyManagerOf?: readonly AppId[];
  /** Removed before products switched people off (`earlierRemovals`). */
  earlier?: readonly AppId[];
}) {
  const suspended = person.status !== "active";
  const agent = person.kind === "agent";
  const statusForm = (
    <ActionForm
      action={setIdentityStatusAction}
      submitLabel={suspended ? "Reinstate" : "Suspend"}
      tone={suspended ? "default" : "danger"}
      size="sm"
      confirm={suspended ? undefined : `Suspend ${person.email}?\n\nThey are signed out and lose access to every product. Each product switches them off within a few minutes: nothing more is done in their name, and nothing is sent to them. Their work stays where it is.`}
    >
      <input type="hidden" name="identityId" value={person.id} />
      <input type="hidden" name="status" value={suspended ? "active" : "suspended"} />
      {suspended && taken.length > 0 && (
        <Checkbox
          name="giveBack"
          label="Give back the access they had"
          description={taken.map((grant) => `${productName(grant.app)}: ${levelLabel(grant.app, grant.role)}`).join(", ")}
        />
      )}
    </ActionForm>
  );

  const handOverLink = (
    <p>
      <Link className={buttonClass({ variant: "secondary", size: "sm" })} href={`/people/${person.id}/hand-over`}>See what they hold and pass it on</Link>
    </p>
  );

  return (
    <div className="admin-person-record">
      <div className="admin-person-meta">
        {suspended && <Chip tone="danger">Suspended</Chip>}
        {agent && <Chip tone="accent">Agent</Chip>}
        <span className="fx-hint">
          {agent
            ? person.ownerName ? `Owned by ${person.ownerName}` : "An assistant, not a person"
            : person.lastLoginAt ? <>Last signed in <LocalTime at={person.lastLoginAt} format="relative" /></> : "Has not signed in yet"}
        </span>
      </div>

      {canWrite && earlier.length > 0 && (
        <Alert tone="warning" live="off" title={`Removed earlier, and still switched on in ${earlier.map(productName).join(", ")}`}>
          They cannot sign in, but the product still has them as they were. <Link href="/people#removed-earlier">Switch them off there</Link>
        </Alert>
      )}

      <section className="admin-person-section" aria-label="Access">
        <SubHead>Access</SubHead>
        <PersonAccess
          identityId={person.id}
          email={person.email}
          agent={agent}
          suspended={suspended}
          grants={person.apps}
          canWrite={canWrite}
          availableApps={availableApps}
          give={give}
        />
      </section>

      {canWrite && suspended && (
        <section className="admin-person-section" aria-label="Reinstate">
          <SubHead>Reinstate</SubHead>
          <p className="fx-hint">
            {taken.length > 0
              ? "Lets them sign in again. Each product switches them back on, as they were, within a few minutes of getting its access back."
              : "Lets them sign in again. They had no access when they were suspended: set it above afterwards."}
          </p>
          {statusForm}
          {handOverLink}
        </section>
      )}
      {canWrite && !suspended && person.id !== viewerId && (
        <Disclosure summary={agent ? "Suspend this agent" : "Suspend this person"}>
          <p className="fx-hint">Signs them out, removes their access to every product and switches them off in each: no mailbox read, no leads or calls handed to them, no booking link, no notices. Their work stays where it is, and reinstating can give the access back.</p>
          {onlyManagerOf.length > 0 && (
            <Alert tone="warning" live="off">
              They are the only person who can manage {onlyManagerOf.map(productName).join(", ")}. A product keeps the last person who can manage it switched on. Give somebody else that level there first, and have them sign in to it once.
            </Alert>
          )}
          {handOverLink}
          {statusForm}
        </Disclosure>
      )}
    </div>
  );
}
