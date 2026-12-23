import Link from "next/link";
import { Chip } from "@brand/react/controls";
import { SettingsGroup, SettingsRow } from "@brand/react/Frame";
import { LocalTime } from "@brand/react/LocalTime";
import { switchOffEarlierAction } from "@/app/(console)/people/removed-earlier-actions";
import { ActionForm } from "@/components/action-form";
import { productName } from "@/lib/workspace-products";
import type { EarlierRemoval } from "@/modules/earlier-removals/service";

/**
 * The people suspended or taken out of a product before products began switching a removed person off
 * (`/people#removed-earlier`), drawn only while there are some. Nothing is taken from them until an Owner says so
 * here, person by person or for all; nothing of theirs is ever deleted.
 */
export function RemovedEarlier({ people }: { people: EarlierRemoval[] }) {
  const list = new Intl.ListFormat("en-GB", { style: "long", type: "conjunction" });
  return (
    <section id="removed-earlier">
      <SettingsGroup
        title={people.length === 1 ? "1 person removed earlier is still switched on in their products" : `${people.length} people removed earlier are still switched on in their products`}
        description="They cannot sign in, but a product may still read their mailbox, hand them leads or calls, keep their booking link open and send them notices. Switching them off stops that. Nothing is deleted, and giving the access back switches them on again. To pass their work to a colleague first, open the person."
      >
        {people.map((person) => (
          <SettingsRow
            key={person.identityId}
            label={<Link href={`/people/${person.identityId}`}>{person.name}</Link>}
            hint={<>{person.suspended ? "Suspended" : "Removed"} <LocalTime at={person.since} format="relative" />. Still as they were in {list.format(person.apps.map(productName))}.</>}
          >
            {person.suspended && <Chip tone="danger">Suspended</Chip>}
            <ActionForm action={switchOffEarlierAction} submitLabel="Switch off there" size="sm" inline confirm={`Switch ${person.name} off in ${list.format(person.apps.map(productName))}?\n\nThe product stops reading their mailbox, handing them work and sending them notices. Nothing is deleted, and giving the access back switches them on again.`}>
              <input type="hidden" name="identityId" value={person.identityId} />
            </ActionForm>
          </SettingsRow>
        ))}
      </SettingsGroup>
      {people.length > 1 && (
        <ActionForm action={switchOffEarlierAction} submitLabel="Switch all of them off" confirm={`Switch all ${people.length} people off in the products that still have them?\n\nNothing is deleted, and giving somebody their access back switches them on again.`} />
      )}
    </section>
  );
}
