"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ActionForm, answerOf } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { Button, buttonClass, Card } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { FormActions, FormGrid } from "@/packages/brand/react/FormLayout";
import { Input } from "@/packages/brand/react/inputs";
import { Icon } from "@/packages/brand/react/icons";
import { List, ListItem } from "@/packages/brand/react/List";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { toast } from "@/packages/brand/react/Toaster";
import type { ActionState } from "@codefox/shared/http/action.ts";
import type { ReleaseState } from "@/lib/db/schema";
import { RELEASE_COPY } from "@/lib/studio/corsac/words";
import "@/components/review/review.css";
import { madeInApp } from "@/packages/brand/react/made-in-app";

/** Drawn only while Corsac is connected. Corsac emails the customer; nothing here sends mail. */
export function ReleaseCard({
  releases,
  canSend,
  why,
  defaults,
  knownEmail,
  request,
  check,
  practice = null,
}: {
  /** Null for a real Corsac. */
  practice?: string | null;
  releases: Array<{ id: string; state: ReleaseState; signerName: string; signerEmail: string; sentAt: string }>;
  /** A release can go now: the words wait, none is out, the template is chosen. */
  canSend: boolean;
  /** What stops it, said instead of the form (no template chosen yet). */
  why: string | null;
  defaults: { name: string; email: string };
  /** The release goes only to the address the studio holds, so there is no field to type another. */
  knownEmail: string | null;
  request: (prev: ActionState, form: FormData) => Promise<ActionState>;
  check: () => Promise<ActionState>;
}) {
  const router = useRouter();
  const [checking, setChecking] = useState(false);
  return (
    <Card>
      <CardHeader title={RELEASE_COPY.card} subtitle={RELEASE_COPY.cardHint} ruled />
      <CardBody>
        <div className="growth-stack">
          {releases.length ? (
            <List label={RELEASE_COPY.card}>
              {releases.map((r) => (
                <ListItem
                  key={r.id}
                  title={`${RELEASE_COPY.state[r.state]}: ${r.signerName}`}
                  sub={
                    <>
                      {r.signerEmail}, sent <LocalTime at={r.sentAt} format="datetime" />
                    </>
                  }
                  trail={
                    r.state === "sent" ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        loading={checking}
                        onClick={async () => {
                          setChecking(true);
                          const done = await answerOf(check());
                          setChecking(false);
                          toast(done.error ?? done.notice ?? RELEASE_COPY.check, { tone: done.error ? "danger" : "info" });
                          router.refresh();
                        }}
                      >
                        {RELEASE_COPY.check}
                      </Button>
                    ) : undefined
                  }
                />
              ))}
            </List>
          ) : null}
          {canSend ? (
            <ActionForm
              action={request}
              onSuccess={(state) => {
                if (state.notice) madeInApp({ app: "corsac", says: state.notice });
                router.refresh();
              }}
              footer={
                <FormActions>
                  <SubmitButton className={buttonClass({ variant: "secondary" })} pendingLabel="Sending…">
                    {RELEASE_COPY.send}
                  </SubmitButton>
                </FormActions>
              }
            >
              <FormGrid columns={2}>
                <Field label="Who signs" required>
                  <Input name="name" defaultValue={defaults.name} maxLength={120} />
                </Field>
                {knownEmail ? (
                  <Field label="Their email address" hint={RELEASE_COPY.knownEmail}>
                    <Input name="email_known" type="email" value={knownEmail} readOnly />
                  </Field>
                ) : (
                  <Field label="Their email address" required>
                    <Input name="email" type="email" defaultValue={defaults.email} maxLength={320} />
                  </Field>
                )}
              </FormGrid>
            </ActionForm>
          ) : why ? (
            <p className="growth-muted">{why}</p>
          ) : null}
          {/* A release that is not real reads plainly as the practice one. */}
          {practice ? (
            <p className="growth-release-practice">
              <Icon name="triangle-alert" size={14} aria-hidden="true" />
              {practice}
            </p>
          ) : null}
        </div>
      </CardBody>
    </Card>
  );
}
