"use client";

import { useState } from "react";
import { ActionForm, SubmitButton } from "@brand/react/ActionForm";
import { CardBody } from "@brand/react/Card";
import { buttonClass } from "@brand/react/controls";
import { EmptyState } from "@brand/react/feedback";
import { Field } from "@brand/react/Form";
import { FormActions } from "@brand/react/FormLayout";
import { SearchInput } from "@brand/react/inputs";
import { RefusedAddresses } from "@/components/refused-addresses";
import { Card, Notice } from "@/components/ui";
import { findRefusalsAction, type FindState } from "./actions";

/** `unread`: the lists, or parts of one, the answer leaves out. */
export function FindAddress({ unread }: { unread: string[] }) {
  const [answer, setAnswer] = useState<FindState | null>(null);
  return (
    <Card title="Look someone up">
      <CardBody>
        <ActionForm
          action={findRefusalsAction}
          onSuccess={setAnswer}
          renderMessage={(message) => <Notice ref={message.ref as React.Ref<HTMLDivElement>} tone={message.tone === "error" ? "bad" : "good"}>{message.text}</Notice>}
        >
          <Field label="Email address or number" hint="All of it or part of it."><SearchInput name="address" autoComplete="off" /></Field>
          <FormActions><SubmitButton className={buttonClass({ variant: "secondary" })} pendingLabel="Looking…">Look up</SubmitButton></FormActions>
        </ActionForm>
      </CardBody>
      {answer?.found && (answer.found.length
        ? <RefusedAddresses caption={`Found for ${answer.asked}`} addresses={answer.found} />
        : <EmptyState filtered title={`${answer.asked} is on none of the lists that were read`}>{unread.length ? `Not read: ${unread.join(", ")}.` : undefined}</EmptyState>)}
      {answer?.more && <CardBody><p className="fx-hint">These are the first 50. Type more of the address.</p></CardBody>}
    </Card>
  );
}
