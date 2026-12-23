"use client";

import NextLink from "next/link";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { Checkbox } from "@/packages/brand/react/Choice";
import { buttonClass, Card } from "@/packages/brand/react/controls";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { NetworkMark, type AdChannel } from "@/components/moments/NetworkMarks";

/** The chooser's list: one tick per account the sign-in reaches, none ticked; Connect keeps the ticked ones. */
export function ChooseAccounts({ accounts, practice, via, action }: { accounts: Array<{ remoteId: string; name: string; platform: string; channel: AdChannel; detail: string }>; practice: boolean; via?: string; action: (prev: ActionState, form: FormData) => Promise<ActionState> }) {
  return (
    <Card>
      <CardHeader title={via ? `Accounts the ${via} key reaches` : "Accounts this sign-in can reach"} subtitle={practice ? "Practice accounts stand in for each platform: nothing leaves this server." : "Tick the ones the company uses."} count={accounts.length} ruled />
      <CardBody>
        <ActionForm
          action={action}
          footer={
            <FormActions>
              <NextLink href="/ads" className={buttonClass({ variant: "secondary" })}>
                Cancel
              </NextLink>
              <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Connecting…">
                Connect
              </SubmitButton>
            </FormActions>
          }
        >
          <ul className="growth-ads-choose" aria-label="Accounts">
            {accounts.map((a) => (
              <li key={a.remoteId}>
                <NetworkMark channel={a.channel} size="lg" />
                <Checkbox name="account" value={a.remoteId} label={`${a.name} (${a.platform})`} description={a.detail} />
              </li>
            ))}
          </ul>
        </ActionForm>
      </CardBody>
    </Card>
  );
}
