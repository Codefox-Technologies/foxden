import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Link } from "@/packages/brand/react/Link";
import { buttonClass } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Input } from "@/packages/brand/react/inputs";
import { List, ListItem } from "@/packages/brand/react/List";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { followAction, stopFollowingAction } from "@/app/(app)/listening/source-actions";
import type { listThreads } from "@/lib/listening/follows";

export function FollowedLinks({ rows, manager, address }: {
  rows: Awaited<ReturnType<typeof listThreads>>;
  manager: boolean;
  address?: string;
}) {
  return (
    <section aria-labelledby="follow" className="growth-sources-section">
      <SectionHead id="follow" title="Follow a conversation" />
      <p className="growth-muted">New public replies go to the inbox for the days you choose. Paste a Hacker News, Bluesky or Mastodon post, a GitHub issue or pull request, or a public RSS or Atom feed of replies.</p>
      {manager ? (
        <ActionForm action={followAction} footer={
          <FormActions>
            <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Adding…">Follow replies</SubmitButton>
          </FormActions>
        }>
          <Field label="Public conversation or replies feed" required>
            <Input name="url" type="url" autoComplete="off" defaultValue={address ?? ""} placeholder="https://" required />
          </Field>
          <Field label="Days to follow" required>
            <Input name="days" type="number" defaultValue="14" min={1} max={365} required />
          </Field>
        </ActionForm>
      ) : <p className="growth-muted">A manager can add or stop a link here.</p>}
      {rows.length ? (
        <List label="Followed links">
          {rows.map(t => (
            <ListItem key={t.id} title={t.url} wrap
              sub={<><Link href={t.url} external>{t.label}</Link> · Until <LocalTime at={t.untilAt.toISOString()} format="datetime" /> · {t.detail ?? (t.lastReadAt ? <>Last checked <LocalTime at={t.lastReadAt.toISOString()} format="relative" /></> : "Waiting for first read")}</>}
              trail={manager ? (
                <ActionForm action={stopFollowingAction.bind(null, t.id)}>
                  <SubmitButton className={buttonClass({ variant: "ghost", size: "sm" })} pendingLabel="Stopping…">Stop following</SubmitButton>
                </ActionForm>
              ) : null}
            />
          ))}
        </List>
      ) : null}
    </section>
  );
}
