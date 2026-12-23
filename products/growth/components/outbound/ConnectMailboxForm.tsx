"use client";

import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { buttonClass, Select } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Input } from "@/packages/brand/react/inputs";
import { toast } from "@/packages/brand/react/Toaster";

type FormRun = (prev: ActionState, form: FormData) => Promise<ActionState>;

/**
 * The connection is proved (a login to both servers, then a message to the member's own address) before
 * anything is kept; the password is sealed and never shown again.
 */
export function ConnectMailboxForm({ owners, viewerId, connect, smtpDefault, exampleDomain }: { owners: Array<{ id: string; name: string }>; viewerId: string; connect: FormRun; smtpDefault: string; exampleDomain: string }) {
  const defaultOwner = owners.some((o) => o.id === viewerId) ? viewerId : (owners[0]?.id ?? "");
  const router = useRouter();
  return (
    <ActionForm
      action={connect}
      onSuccess={(state) => {
        toast(state.notice ?? "Connected.", { tone: "success" });
        router.refresh();
      }}
      footer={
        <FormActions>
          <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Proving the connection…">
            Connect the mailbox
          </SubmitButton>
        </FormActions>
      }
    >
      <div className="growth-stack">
        <div className="growth-columns">
          <Field label="The mailbox's address" hint={`On an outreach domain that passes its checks, such as jo@${exampleDomain}.`}>
            <Input name="address" placeholder={`jo@${exampleDomain}`} required maxLength={254} />
          </Field>
          <Field label="Whose mailbox it is" hint="The member the mail comes from: you, unless you connect one for a colleague.">
            <Select name="owner_id" defaultValue={defaultOwner} search={false}>
              {owners.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <div className="growth-columns">
          <Field label="The server that sends its mail" hint="Such as smtp.yourmailservice.com.">
            <Input name="smtp_host" placeholder={smtpDefault} required maxLength={253} />
          </Field>
          <Field label="SMTP port" hint="465 for TLS, 587 for STARTTLS.">
            <Input name="smtp_port" defaultValue="465" inputMode="numeric" maxLength={5} required />
          </Field>
        </div>
        <div className="growth-columns">
          <Field label="The server it reads mail from" hint="Such as imap.yourmailservice.com.">
            <Input name="imap_host" placeholder={smtpDefault.replace(/^smtp\./, "imap.")} required maxLength={253} />
          </Field>
          <Field label="IMAP port" hint="993 for TLS.">
            <Input name="imap_port" defaultValue="993" inputMode="numeric" maxLength={5} required />
          </Field>
        </div>
        <div className="growth-columns">
          <Field label="The security" hint="TLS from the first byte, or STARTTLS. Plain is refused: it would send the password unguarded.">
            <Select name="security" defaultValue="tls" search={false}>
              <option value="tls">TLS</option>
              <option value="starttls">STARTTLS</option>
            </Select>
          </Field>
          <Field label="The sign-in name" hint="The name the mail service knows this mailbox by.">
            <Input name="user" maxLength={254} required />
          </Field>
        </div>
        <Field label="The password" hint="An app password where the service offers one. It is sealed and never shown again.">
          <Input name="password" type="password" autoComplete="new-password" required maxLength={254} />
        </Field>
        <Field label="The signature under every message it sends" hint="Plain text, at most 600 characters.">
          <Input name="signature" maxLength={600} />
        </Field>
      </div>
    </ActionForm>
  );
}

/**
 * A plain form the browser posts, so it leaves for the provider's consent page. A manager may name the
 * member it is for.
 */
export function ProviderConnectButtons({ owners, viewerId, chooseOwner, google, microsoft }: { owners: Array<{ id: string; name: string }>; viewerId: string; chooseOwner: boolean; google: boolean; microsoft: boolean }) {
  const defaultOwner = owners.some((o) => o.id === viewerId) ? viewerId : (owners[0]?.id ?? "");
  return (
    <form method="post" action={google ? "/api/outbound/connect/google" : "/api/outbound/connect/microsoft"} className="growth-stack">
      {chooseOwner ? (
        <Field label="Whose mailbox it is" hint="The member the mail comes from: you, unless you connect one for a colleague.">
          <Select name="owner_id" defaultValue={defaultOwner} search={false}>
            {owners.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      <FormActions>
        {google ? (
          <button type="submit" formAction="/api/outbound/connect/google" className={buttonClass({ variant: "secondary" })}>
            Sign in with Google
          </button>
        ) : null}
        {microsoft ? (
          <button type="submit" formAction="/api/outbound/connect/microsoft" className={buttonClass({ variant: "secondary" })}>
            Sign in with Microsoft
          </button>
        ) : null}
      </FormActions>
    </form>
  );
}

/** A blank password keeps the old one. */
export function ChangeConnectionForm({ change, smtpDefault }: { change: FormRun; smtpDefault: string }) {
  const router = useRouter();
  return (
    <ActionForm
      action={change}
      onSuccess={(state) => {
        toast(state.notice ?? "The connection is changed.", { tone: "success" });
        router.refresh();
      }}
      footer={
        <FormActions>
          <SubmitButton className={buttonClass({ variant: "secondary" })} pendingLabel="Proving the connection…">
            Save the connection
          </SubmitButton>
        </FormActions>
      }
    >
      <div className="growth-stack">
        <div className="growth-columns">
          <Field label="The server that sends its mail">
            <Input name="smtp_host" placeholder={smtpDefault} required maxLength={253} />
          </Field>
          <Field label="SMTP port">
            <Input name="smtp_port" inputMode="numeric" maxLength={5} required />
          </Field>
        </div>
        <div className="growth-columns">
          <Field label="The server it reads mail from">
            <Input name="imap_host" placeholder={smtpDefault.replace(/^smtp\./, "imap.")} required maxLength={253} />
          </Field>
          <Field label="IMAP port">
            <Input name="imap_port" inputMode="numeric" maxLength={5} required />
          </Field>
        </div>
        <div className="growth-columns">
          <Field label="The security">
            <Select name="security" defaultValue="tls" search={false}>
              <option value="tls">TLS</option>
              <option value="starttls">STARTTLS</option>
            </Select>
          </Field>
          <Field label="The sign-in name">
            <Input name="user" maxLength={254} required />
          </Field>
        </div>
        <Field label="The password" hint="Leave blank to keep the one that is sealed, while the servers and sign-in stay the same. Any change to them needs it typed again.">
          <Input name="password" type="password" autoComplete="new-password" maxLength={254} />
        </Field>
      </div>
    </ActionForm>
  );
}
