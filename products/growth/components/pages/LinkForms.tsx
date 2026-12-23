"use client";

import { useEffect, useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm, answerOf } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Switch } from "@/packages/brand/react/Choice";
import { Button, buttonClass, Select } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle, useConfirm } from "@/packages/brand/react/Dialog";
import { Segmented } from "@/packages/brand/react/Filter";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { Input, PasswordInput } from "@/packages/brand/react/inputs";
import { Accordion } from "@/packages/brand/react/Navigation";
import { TagInput } from "@/packages/brand/react/TagInput";
import { WallTime } from "@/components/social/WallTime";
import { LINK_PASSWORD, LINK_REFUSE } from "@/lib/pages/words";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import "./pages.css";

/**
 * Short links' controls: New short link (a dialog), the fields of where a link goes (shared by New and the link's own
 * Change form), Turn on and Turn off, and the card for a link a tool asked to turn on (the page draws the one release
 * pair in it). Each is a library control over a server action in `app/(app)/links/actions.ts`.
 */

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;
export interface PageChoice {
  id: string;
  name: string;
  live: boolean;
}
/** An address a link may be shown on: `id` "" is Growth's own; `prefix` is how the address reads before the code. */
interface AddressChoice {
  id: string;
  label: string;
  prefix: string;
}
export interface LinkWhere {
  to: "page" | "address";
  pageId: string;
  destination: string;
  code: string;
  domainId: string;
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
}

/** When a link ends, where it sends people after, and whether it carries a password, as its form shows them. */
export interface LinkMore {
  /** Its end as an ISO time, or "". */
  endsAt: string;
  afterTo: "none" | "page" | "address";
  afterPageId: string;
  afterDestination: string;
  /** When its password was set ("Set on 3 December by Tamsin Reed"), or null for none. */
  password: string | null;
  /** While the link is live: an end may only come sooner, where it sends after is fixed, a password only replaced. */
  live: boolean;
  /** Its tags (any time, live or not), and the tags in use to offer. */
  tags: readonly string[];
  tagsInUse: readonly string[];
}

/** A wall time from an ISO instant, in the browser's own zone, for the date-and-time field ("2027-01-31T18:00"). */
const wallOf = (iso: string) => {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const instantOf = (wall: string) => (wall && !Number.isNaN(new Date(wall).getTime()) ? new Date(wall).toISOString() : "");

/**
 * More: when it ends (posted as `endsAt`, an instant, with `endsGiven`), where it sends people after (`afterTo`,
 * `afterPageId`, `afterDestination`) and a password (`password`, written and never shown again). On a live link the end
 * may only come sooner and a password only be set or replaced; the rest waits until it is off, as each field says.
 */
function MoreFields({ pages, more }: { pages: readonly PageChoice[]; more: LinkMore }) {
  const passwordHint = LINK_PASSWORD.hint;
  const liveLocked = { end: LINK_REFUSE.endLater, password: LINK_REFUSE.passwordAway };
  const [wall, setWall] = useState(wallOf(more.endsAt));
  const [afterTo, setAfterTo] = useState(more.afterTo);
  const [tags, setTags] = useState<string[]>([...more.tags]);
  // The person's own clock, read once mounted (the server has none): the field shows and posts that wall time.
  const [zone, setZone] = useState<string | undefined>(undefined);
  useEffect(() => setZone(Intl.DateTimeFormat().resolvedOptions().timeZone), []);
  return (
    <div className="growth-stack">
      <input type="hidden" name="tagsGiven" value="1" />
      <input type="hidden" name="tags" value={tags.join(",")} />
      <Field label="Tags" optional hint="To find and filter links. They change nothing about where it goes.">
        <TagInput options={more.tagsInUse.map((t) => ({ value: t, label: t }))} value={tags} onValueChange={setTags} max={10} />
      </Field>
      <input type="hidden" name="endsGiven" value="1" />
      <input type="hidden" name="endsAt" value={instantOf(wall)} />
      <Field label="Ends" optional hint={more.live ? `It may end sooner. ${liveLocked.end}` : "On your clock. People who open it after are sent where you say below, or told it has ended."}>
        <WallTime value={wall} onValueChange={setWall} timeZone={zone} />
      </Field>
      {wall ? (
        more.live ? null : (
          <>
            <input type="hidden" name="afterTo" value={afterTo} />
            <Field label="After it ends, send people to">
              <Segmented label="After it ends" size="sm" value={afterTo} onValueChange={(v) => setAfterTo(v as LinkMore["afterTo"])} options={[{ value: "none", label: "Tell them it ended" }, { value: "page", label: "A page" }, { value: "address", label: "An address" }]} />
            </Field>
            {afterTo === "page" ? (
              <Field label="Page">
                <Select name="afterPageId" defaultValue={more.afterPageId} required>
                  <option value="">Choose a page</option>
                  {pages.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.live ? p.name : `${p.name} (not live yet)`}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : afterTo === "address" ? (
              <Field label="Address" hint="An https address.">
                <Input name="afterDestination" defaultValue={more.afterDestination} maxLength={2000} inputMode="url" spellCheck={false} autoComplete="off" placeholder="https://" required />
              </Field>
            ) : null}
          </>
        )
      ) : null}
      <Field label={more.password ? "Replace the password" : "Password"} optional hint={`${more.password ? `${more.password}. ` : ""}12 or more characters. ${passwordHint}`}>
        <PasswordInput name="password" autoComplete="new-password" minLength={12} maxLength={256} />
      </Field>
      {more.password && more.live ? <p className="growth-muted">{liveLocked.password}</p> : null}
    </div>
  );
}

/**
 * Where a link goes, the address it is shown on, its code and its campaign tags: posted as `to`, `pageId` or
 * `destination`, `domainId`, `code`, and the tags. The code's field reads the chosen address before it.
 */
function WhereFields({ pages, start, addresses }: { pages: readonly PageChoice[]; start: LinkWhere; addresses: readonly AddressChoice[] }) {
  const [to, setTo] = useState(start.to);
  const [shown, setShown] = useState(start.domainId);
  const prefix = (addresses.find((a) => a.id === shown) ?? addresses[0])?.prefix ?? "";
  const [tags, setTags] = useState(Boolean(start.utmSource || start.utmMedium || start.utmCampaign));
  return (
    <div className="growth-stack">
      <input type="hidden" name="to" value={to} />
      <Field label="Where it goes">
        <Segmented label="Where it goes" size="sm" value={to} onValueChange={(v) => setTo(v as LinkWhere["to"])} options={[{ value: "page", label: "One of your pages" }, { value: "address", label: "An address" }]} />
      </Field>
      {to === "page" ? (
        <Field label="Page" hint="People go to its live address when they open the link. A page that is not live sends nobody anywhere.">
          <Select name="pageId" defaultValue={start.pageId} required>
            <option value="">Choose a page</option>
            {pages.map((p) => (
              <option key={p.id} value={p.id}>
                {p.live ? p.name : `${p.name} (not live yet)`}
              </option>
            ))}
          </Select>
        </Field>
      ) : (
        <Field label="Address" hint="An https address, such as https://yourcompany.com/price-book.">
          <Input name="destination" defaultValue={start.destination} maxLength={2000} inputMode="url" spellCheck={false} autoComplete="off" placeholder="https://" required />
        </Field>
      )}
      {addresses.length > 1 ? (
        <Field label="Shown at" hint="The address people see, copy and scan. The code also works at every other address.">
          <Select name="domainId" value={shown} onChange={(e) => setShown(e.target.value)}>
            {addresses.map((a) => (
              <option key={a.id || "own"} value={a.id}>
                {a.label}
              </option>
            ))}
          </Select>
        </Field>
      ) : (
        <input type="hidden" name="domainId" value={shown} />
      )}
      <Field label="Code" hint="Lower-case letters, digits and hyphens. People see and type it.">
        <Input name="code" defaultValue={start.code} maxLength={40} spellCheck={false} autoComplete="off" leading={<span className="growth-page-prefix">{prefix}</span>} required />
      </Field>
      <Switch label="Add campaign tags" checked={tags} onCheckedChange={setTags} />
      {tags ? (
        <div className="growth-columns">
          <Field label="Source" optional hint="For a page, its code when left out.">
            <Input name="utmSource" defaultValue={start.utmSource} maxLength={60} autoComplete="off" />
          </Field>
          <Field label="Medium" optional hint="Such as flyer, post or poster.">
            <Input name="utmMedium" defaultValue={start.utmMedium} maxLength={60} autoComplete="off" />
          </Field>
          <Field label="Campaign" optional>
            <Input name="utmCampaign" defaultValue={start.utmCampaign} maxLength={60} autoComplete="off" />
          </Field>
        </div>
      ) : (
        <>
          <input type="hidden" name="utmSource" value={start.utmSource} />
          <input type="hidden" name="utmMedium" value={start.utmMedium} />
          <input type="hidden" name="utmCampaign" value={start.utmCampaign} />
        </>
      )}
    </div>
  );
}

export function NewShortLink({
  action,
  pages,
  code,
  addresses,
  domainId,
  label = "New short link",
  primary = true,
  name = "",
  destination,
  tagsInUse = [],
  openNow = false,
}: {
  action: Run;
  pages: readonly PageChoice[];
  code: string;
  addresses: readonly AddressChoice[];
  domainId: string;
  label?: string;
  primary?: boolean;
  /** Filled in, as a form's record opens it for the form's address. */
  name?: string;
  destination?: string;
  tagsInUse?: readonly string[];
  /** Open as the page opens: "New" was already pressed, in a campaign. */ 
  openNow?: boolean;
}) {
  const [open, setOpen] = useState(openNow);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button type="button" variant={primary ? "primary" : "secondary"} onClick={() => setOpen(true)}>
        <Icon name="plus" />
        {label}
      </Button>
      <DialogContent size="md" closeLabel="Close">
        <DialogTitle>New short link</DialogTitle>
        <DialogDescription>A short address that counts clicks and sends people on. It is live as soon as you make it.</DialogDescription>
        <ActionForm
          action={action}
          footer={
            <FormActions>
              <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Making…">
                Make the link
              </SubmitButton>
            </FormActions>
          }
        >
          <div className="growth-stack">
            <Field label="Name" required hint="Yours to find it by, such as Open day flyer.">
              <Input name="name" defaultValue={name} maxLength={120} required autoComplete="off" data-autofocus="" />
            </Field>
            <WhereFields pages={pages} addresses={addresses} start={{ to: destination || !pages.length ? "address" : "page", pageId: "", destination: destination ?? "", code, domainId, utmSource: "", utmMedium: "", utmCampaign: "" }} />
            <Accordion items={[{ value: "more", title: "More", meta: "Tags, ends, password", content: <MoreFields pages={pages} more={{ endsAt: "", afterTo: "none", afterPageId: "", afterDestination: "", password: null, live: false, tags: [], tagsInUse }} /> }]} />
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

/** A link's own Change form: its name always; where it goes, its code and its tags while it is not live. */
export function ChangeLink({ action, name, pages, start, addresses, locked, more }: { action: Run; name: string; pages: readonly PageChoice[]; start: LinkWhere; addresses: readonly AddressChoice[]; locked: string | null; more: LinkMore }) {
  return (
    <ActionForm
      action={action}
      onSuccess={(state) => toast(state.notice ?? "Saved.", { tone: "success" })}
      footer={
        <FormActions>
          <SubmitButton className={buttonClass({ variant: "secondary" })} pendingLabel="Saving…">
            Save
          </SubmitButton>
        </FormActions>
      }
    >
      <div className="growth-stack">
        <Field label="Name" required>
          <Input name="name" defaultValue={name} maxLength={120} required autoComplete="off" />
        </Field>
        {locked ? <p className="growth-muted">{locked}</p> : <WhereFields pages={pages} addresses={addresses} start={start} />}
        {/* Flush with the form's own fields: a box round More would frame three fields inside a section that frames none. */}
        <Accordion flush fullWidth items={[{ value: "more", title: "More", meta: "Tags, ends, password", content: <MoreFields pages={pages} more={more} /> }]} defaultValue={more.endsAt || more.password || more.tags.length ? ["more"] : []} />
      </div>
    </ActionForm>
  );
}

/** Turn on (a person's own: live at once) or Turn off (never held), each confirmed. */
export function LinkSwitch({ live, name, run }: { live: boolean; name: string; run: () => Promise<ActionState> }) {
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const go = async () => {
    const ok = await confirm(
      live
        ? { title: `Turn off ${name}?`, message: "Anyone who opens it is told it is no longer available, within 30 seconds. You can turn it on again.", confirmLabel: "Turn off", tone: "danger" }
        : { title: `Turn on ${name}?`, message: "It sends people on at once, to where it goes now.", confirmLabel: "Turn on", tone: "primary" },
    );
    if (!ok) return;
    setBusy(true);
    try {
      const done = await answerOf(run());
      if (done.error) toastError(live ? "Not turned off" : "Not turned on", done.error);
      else toast(done.notice ?? "Done.", { tone: "success" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button type="button" variant={live ? "secondary" : "primary"} loading={busy} loadingLabel={live ? "Turning off…" : "Turning on…"} onClick={() => void go()}>
      <Icon name={live ? "link-2-off" : "link-2"} />
      {live ? "Turn off" : "Turn on"}
    </Button>
  );
}

/** Take a link's password away (only while it is off), confirmed: anyone with the address gets through after. */
export function RemovePassword({ name, run }: { name: string; run: () => Promise<ActionState> }) {
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      loading={busy}
      loadingLabel="Taking it away…"
      onClick={() =>
        void confirm({ title: `Take the password off ${name}?`, message: "Once it is on again, anyone with the address gets through.", confirmLabel: "Take it away", tone: "danger" }).then(async (ok) => {
          if (!ok) return;
          setBusy(true);
          try {
            const done = await answerOf(run());
            if (done.error) toastError("Not taken away", done.error);
            else toast(done.notice ?? "Password taken away.", { tone: "success" });
          } finally {
            setBusy(false);
          }
        })
      }
    >
      Take it away
    </Button>
  );
}
