"use client";

import Link from "next/link";
import { useState } from "react";
import { ActionForm as SuiteActionForm } from "@brand/react/ActionForm";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@brand/react/Dialog";
import { Textarea } from "@brand/react/inputs";
import { CopyField } from "@brand/react/copy";
import { buttonClass } from "@brand/react/controls";
import { Icon } from "@brand/react/icons";
import { toastError } from "@brand/react/toast-store";
import { MAIL_OFF_COPY } from "@codefox/shared/email/outcome.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { invitePeopleAction, type InvitePeopleState } from "@/app/(console)/actions";
import { AccessLevels, type LevelModel } from "@/components/access-levels";
import { appMessageForDisplay } from "@/components/app-mark";
import { Badge, Button, Field, Notice } from "@/components/ui";
import { MAX_PEOPLE, parseAddresses, type BroughtIn } from "@/modules/invitations/people";

/**
 * **Two buttons, and only one sends mail**: "Invite and email" posts `send=email`; "Make links only" and the
 * submit chord do not. With no mail sender the first is not drawn.
 * A link is shown once (only its hash is stored), so the dialog stays open on the outcome until the Owner
 * closes it.
 */
export function InviteSomeone({
  orgId,
  apps,
  models,
  mail,
  domain,
  open = false,
}: {
  orgId: string;
  apps: readonly AppId[];
  models: readonly LevelModel[];
  mail: boolean;
  /** To say when an address is outside it. Null when it has none. */
  domain: string | null;
  open?: boolean;
}) {
  const [pasted, setPasted] = useState("");
  const [round, setRound] = useState(0);
  // The form's own pending state is not handed out, so it is read from its submit and its answer.
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<readonly BroughtIn[]>([]);
  const { people, unreadable } = parseAddresses(pasted);
  const outside = domain ? people.filter((person) => !person.email.endsWith(`@${domain}`)) : [];
  const n = people.length;
  const done = outcome.length > 0;
  const whom = n === 1 ? "1 person" : `${n} people`;

  return (
    <Dialog defaultOpen={open}>
      <DialogTrigger className={buttonClass({ variant: "primary" })}>
        <Icon name="user-plus" />
        Invite people
      </DialogTrigger>
      <DialogContent size="lg" closeLabel="Close">
        <DialogTitle>Invite people</DialogTitle>
        <DialogDescription>
          {mail
            ? "Each person gets one email that says you invited them and leads to sign-in. Or make links and send them yourself."
            : "You get a link for each person to send yourself."}
        </DialogDescription>
        <SuiteActionForm<InvitePeopleState>
          action={invitePeopleAction}
          className="mt-4"
          messageAt="end"
          onSubmit={() => setPending(true)}
          onError={(state) => {
            setPending(false);
            toastError("Invite people did not go through", appMessageForDisplay(state.error ?? ""));
          }}
          onSuccess={(state) => {
            setPending(false);
            setOutcome(state.people ?? []);
            setPasted("");
            setRound((current) => current + 1);
          }}
          renderMessage={({ tone, text, ref }) => (
            <div className="admin-form-message mt-3">
              <Notice ref={ref as React.RefObject<HTMLDivElement>} tone={tone === "error" ? "bad" : "good"}>
                <span className="whitespace-pre-line break-words">{appMessageForDisplay(text)}</span>
              </Notice>
            </div>
          )}
          footer={
            <>
              <Outcome people={outcome} />
              {done && (
                <Button type="button" variant="secondary" className="mt-4" onClick={() => setOutcome([])}>
                  Invite more people
                </Button>
              )}
            </>
          }
        >
          <input type="hidden" name="orgId" value={orgId} />
          {/* A link is shown once, so it must not sit under ten rows of levels. */}
          <div className="grid gap-4" hidden={done}>
            <Field
              label="Email addresses"
              hint={
                unreadable.length > 0
                  ? `Not an email address: ${unreadable.join(", ")}`
                  : n > MAX_PEOPLE
                    ? `That is ${n} people. Invite up to ${MAX_PEOPLE} at a time.`
                    : outside.length > 0
                    ? `${outside.length === 1 ? "1 address is" : `${outside.length} addresses are`} outside ${domain}: ${outside.map((person) => person.email).join(", ")}. They join your company all the same.`
                    : "One per line, or separated by commas. A name can come first: Alex Rivera <alex@acme.com>."
              }
            >
              <Textarea
                name="addresses"
                required
                rows={3}
                autoGrow
                maxRows={10}
                value={pasted}
                onValueChange={setPasted}
                placeholder={"alex@acme.com\nsam@acme.com"}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
              />
            </Field>
            <AccessLevels key={round} apps={apps} models={models} idPrefix="invite-level" />
            {!mail && (
              <Notice tone="warn">
                {MAIL_OFF_COPY.replace("went out", "goes out")} You get each person&rsquo;s link to copy.{" "}
                <Link href="/server/connections" className="underline underline-offset-4">Set up email</Link>
              </Notice>
            )}
          </div>
          {!done && <Buttons mail={mail} whom={n > 0 ? whom : null} pending={pending} />}
        </SuiteActionForm>
      </DialogContent>
    </Dialog>
  );
}

/** Only the first posts `send=email`. */
function Buttons({ mail, whom, pending }: { mail: boolean; whom: string | null; pending: boolean }) {
  return (
    <div className="mt-4 flex flex-wrap gap-2">
      {mail && (
        <Button type="submit" name="send" value="email" variant="primary" loading={pending} loadingLabel="Working…">
          {whom ? `Invite and email ${whom}` : "Invite and email"}
        </Button>
      )}
      <Button type="submit" name="send" value="links" variant={mail ? "secondary" : "primary"} disabled={pending}>
        {mail ? "Make links only" : whom ? `Make a link for ${whom}` : "Make links"}
      </Button>
    </div>
  );
}

const RESULT: Record<BroughtIn["result"], { word: string; tone: "good" | "neutral" | "bad" }> = {
  invited: { word: "Invited", tone: "good" },
  given: { word: "Access given", tone: "good" },
  unchanged: { word: "Nothing to do", tone: "neutral" },
  refused: { word: "Left out", tone: "bad" },
};

const MAIL: Record<BroughtIn["mail"], string | null> = {
  sent: "Emailed.",
  failed: "The email could not be sent.",
  no_sender: null,
  not_asked: null,
  none: null,
};

function Outcome({ people }: { people: readonly BroughtIn[] }) {
  if (people.length === 0) return null;
  return (
    <ul className="mt-4 grid gap-3" aria-label="What happened for each person">
      {people.map((person) => (
        <li key={person.email} className="grid gap-1.5">
          <span className="flex flex-wrap items-center gap-2">
            <span className="break-all text-sm font-medium text-fg">{person.email}</span>
            <Badge tone={RESULT[person.result].tone}>{RESULT[person.result].word}</Badge>
          </span>
          {(MAIL[person.mail] || person.note || person.replacedEarlier) && (
            <span className="fx-hint">
              {[MAIL[person.mail], person.replacedEarlier ? "Their earlier link no longer works." : null, person.note].filter(Boolean).join(" ")}
            </span>
          )}
          {person.url && <CopyField value={person.url} label={`Invitation link for ${person.email}`} action="Copy link" />}
        </li>
      ))}
    </ul>
  );
}
