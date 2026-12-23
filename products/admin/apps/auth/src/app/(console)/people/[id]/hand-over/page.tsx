import Link from "next/link";
import { notFound } from "next/navigation";
import { Chip, Select, buttonClass } from "@brand/react/controls";
import { SettingsGroup, SettingsRow } from "@brand/react/Frame";
import { Alert } from "@brand/react/Notice";
import { ActionForm } from "@/components/action-form";
import { SuiteHead } from "@brand/react/SuiteHead";
import { AdminPageHeader as PageHeader } from "@/components/workspace";
import { db } from "@/db/client";
import { NOT_READ_WORDS, heldWords, movable } from "@/lib/hand-over-words";
import { requireOwner } from "@/lib/session";
import { productName } from "@/lib/workspace-products";
import { holdingsLook, receivers, type Held, type Receiver } from "@/modules/hand-over/service";
import { getIdentity } from "@/modules/identities/service";
import { handOverAction } from "./actions";

export const metadata = { title: "Hand over" };
export const dynamic = "force-dynamic";

/** Counts only: Admin has no titles to show, and keeps nothing. A product that could not be asked is named. */
export default async function HandOverPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requireOwner();
  const identity = await getIdentity(db, id);
  if (!identity) notFound();
  const [held, takers] = await Promise.all([holdingsLook(db, identity.id), receivers(db, identity.id)]);
  const name = identity.name ?? identity.email;
  const here = `/people/${identity.id}/hand-over`;
  const unread = held.flatMap((h) => ("notRead" in h && (h.notRead === "no_answer" || h.notRead === "too_old") ? [productName(h.app)] : []));
  const kept = held.flatMap((h) => ("answer" in h && h.answer.person === "kept" ? [productName(h.app)] : []));
  const toMove = held.some((h) => "answer" in h && movable(h.answer.holdings) > 0);

  return (
    <div className="admin-page">
      <PageHeader title={`What ${name} holds`} description="Their open work in each product, as counts, and who takes it over." back={{ href: `/people/${identity.id}`, label: name }} />

      {unread.length > 0 && (
        <Alert tone="warning" title={`Not read: ${unread.join(", ")}`}>
          They may hold work there. <Link href={here}>Ask again</Link>
        </Alert>
      )}
      {kept.length > 0 && (
        <Alert tone="warning" title={`Still switched on in ${kept.join(", ")}`}>
          They are the last person who can manage it there, so it kept them. Give somebody else that level, have them sign in to it once, and it switches this person off within a few minutes.
        </Alert>
      )}

      <ActionForm action={handOverAction} submitLabel="Hand over" tone="primary" hideSubmit={!toMove || takers.length === 0}>
        <input type="hidden" name="identityId" value={identity.id} />
        {toMove && takers.length > 0 && (
          <SettingsGroup title="Who takes it over">
            <SettingsRow
              id="hand-over-all"
              label="Everything"
              hint="One colleague for every product, unless you choose another for a product below."
              control={
                <Select name="all" defaultValue="">
                  <option value="">Choose for each product</option>
                  {takers.map((taker) => <option key={taker.identityId} value={taker.identityId}>{taker.name}</option>)}
                </Select>
              }
            />
          </SettingsGroup>
        )}
        {toMove && takers.length === 0 && <Alert tone="info" live="off">Nobody else can take work over yet: a colleague needs access to the product and to have signed in to it once.</Alert>}
        <SettingsGroup title="In each product" description="Nobody outside is told: no client, guest or signer gets a message when work changes hands.">
          {held.map((h) => productRow(h, takers))}
        </SettingsGroup>
      </ActionForm>

      <p className="fx-hint">
        Asked just now. Admin keeps the counts nowhere, and never sees what the items are called. <Link className={buttonClass({ variant: "ghost", size: "sm" })} href={here}>Ask again</Link>
      </p>
    </div>
  );
}

function productRow(h: Held, takers: readonly Receiver[]) {
  const icon = <SuiteHead app={h.app} tile size={20} />;
  const label = productName(h.app);
  if ("notRead" in h) {
    const quiet = h.notRead === "not_installed" || h.notRead === "no_account";
    return <SettingsRow key={h.app} dense icon={icon} label={label} hint={NOT_READ_WORDS[h.notRead]}><Chip tone={quiet ? "neutral" : "warning"}>{quiet ? "Nothing here" : "Not read"}</Chip></SettingsRow>;
  }
  const { held, notes } = heldWords(h.answer.holdings);
  const hint = [held, ...notes].join(" ");
  const can = takers.filter((taker) => taker.apps.includes(h.app));
  if (movable(h.answer.holdings) === 0 || can.length === 0) {
    return <SettingsRow key={h.app} dense icon={icon} label={label} hint={movable(h.answer.holdings) > 0 ? `${hint} Nobody else has an account there to take it.` : hint} />;
  }
  return (
    <SettingsRow
      key={h.app}
      id={`hand-over-${h.app}`}
      dense
      icon={icon}
      label={label}
      hint={hint}
      control={
        <Select name={`to.${h.app}`} defaultValue="">
          <option value="">The colleague chosen above</option>
          <option value="leave">Leave it with them</option>
          {can.map((taker) => <option key={taker.identityId} value={taker.identityId}>{taker.name}</option>)}
        </Select>
      }
    />
  );
}
