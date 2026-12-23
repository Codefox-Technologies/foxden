import { asc, eq } from "drizzle-orm";
import { ConnectMailboxForm, ProviderConnectButtons } from "@/components/outbound/ConnectMailboxForm";
import { Button } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/packages/brand/react/Dialog";
import { FormSection } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { decideAccess } from "@/lib/access/feed";
import type { User } from "@/lib/auth/session";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { oauthReady } from "@/lib/outbound/mail/oauth-connect";
import { OUTREACH_SETTINGS_WORDS } from "@/lib/outbound/mail-words";
import { connectMailboxAction } from "./mailboxes/actions";

/**
 * Google and Microsoft are drawn only while their client is set. Any other service's connection is proved before
 * anything is kept.
 */
export async function ConnectMailbox({ user, manager, domains, primary }: { user: User; manager: boolean; domains: string[]; primary: boolean }) {
  // Only people who can use Growth now (their access in Admin not ended) may own a mailbox.
  const people = manager ? await getDb().select({ id: users.id, name: users.name }).from(users).where(eq(users.kind, "person")).orderBy(asc(users.name)) : [];
  const allowed = await Promise.all(people.map(async (p) => (await decideAccess(p.id)).allow));
  const owners = people.filter((_, i) => allowed[i]);
  const list = owners.length > 0 ? owners : [{ id: user.id, name: user.name ?? user.email }];
  const ready = { google: oauthReady("google"), microsoft: oauthReady("microsoft") };
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant={primary ? "primary" : "secondary"}>
          <Icon name="plus" /> Connect a mailbox
        </Button>
      </DialogTrigger>
      <DialogContent size="lg" closeLabel="Close">
        <DialogTitle>Connect a mailbox</DialogTitle>
        <DialogDescription className="growth-dialog-desc">{`An address on ${domains.join(" or ")}. ${HEAD.name} asks only to send and read its mail. ${OUTREACH_SETTINGS_WORDS.readAndKept}`}</DialogDescription>
        <div className="growth-stack">
          {ready.google || ready.microsoft ? (
            <FormSection stacked title="In your Google or Microsoft account" description="Sign in as the outreach mailbox.">
              <ProviderConnectButtons owners={list} viewerId={user.id} chooseOwner={manager && owners.length > 1} google={ready.google} microsoft={ready.microsoft} />
            </FormSection>
          ) : null}
          <FormSection stacked title="On another mail service" description="Any mail service with SMTP and IMAP.">
            <ConnectMailboxForm owners={list} viewerId={user.id} connect={connectMailboxAction} smtpDefault="smtp.yourmailservice.com" exampleDomain={domains[0]!} />
          </FormSection>
        </div>
      </DialogContent>
    </Dialog>
  );
}
