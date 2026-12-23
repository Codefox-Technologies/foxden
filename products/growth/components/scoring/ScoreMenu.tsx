"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ActionForm, answerOf } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { buttonClass, Select } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle, useConfirm } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input, NumberInput } from "@/packages/brand/react/inputs";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/packages/brand/react/Popover";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { POINTS_LIMITS } from "@/lib/scoring/model";
import { SCORE_COPY } from "@/lib/scoring/words";
import { addScorePointsAction, stopScoringAction } from "./actions";

/** Add points is anyone's; Stop scoring this person is a manager's, confirmed. */
export function ScoreMenu({ contactId, name, groups, manage, objected }: { contactId: string; name: string; groups: Array<{ id: string; name: string }>; manage: boolean; objected: boolean }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [adding, setAdding] = useState(false);
  return (
    <>
      <Menu>
        <MenuTrigger className={buttonClass({ variant: "ghost", size: "sm" })} aria-label={`What to do with ${name}'s score`}>
          <Icon name="more" />
        </MenuTrigger>
        <MenuContent align="end">
          {objected ? null : (
            <MenuItem onSelect={() => setAdding(true)}>
              <Icon name="plus" /> {SCORE_COPY.addPoints}
            </MenuItem>
          )}
          {manage && !objected ? (
            <MenuItem
              tone="danger"
              onSelect={async () => {
                if (!(await confirm({ title: `${SCORE_COPY.stop}?`, message: SCORE_COPY.stopConfirm(name), confirmLabel: SCORE_COPY.stop, tone: "danger" }))) return;
                const done = await answerOf(stopScoringAction(contactId));
                if (done.error) return toastError("Not recorded", done.error);
                toast(done.notice ?? "Done.", { tone: "success" });
                router.refresh();
              }}
            >
              <Icon name="ban" /> {SCORE_COPY.stop}
            </MenuItem>
          ) : null}
        </MenuContent>
      </Menu>
      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent size="sm" closeLabel="Close">
          <DialogTitle>{SCORE_COPY.addPoints}</DialogTitle>
          <DialogDescription>They fade like any point, and show on {name}&apos;s score with your name and why.</DialogDescription>
          <ActionForm
            action={addScorePointsAction.bind(null, contactId)}
            closeDialogOnSuccess
            onSuccess={(state) => {
              toast(state.notice ?? "Added.", { tone: "success" });
              router.refresh();
            }}
            footer={
              <FormActions>
                <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Adding…">
                  {SCORE_COPY.addPoints}
                </SubmitButton>
              </FormActions>
            }
          >
            <Field label="Points" required hint="From -100 to 100.">
              <NumberInput name="points" min={-POINTS_LIMITS.points} max={POINTS_LIMITS.points} defaultValue="10" />
            </Field>
            <Field label="Why" required hint="Met at the Harrogate trade show, say.">
              <Input name="reason" maxLength={POINTS_LIMITS.reason} data-autofocus="" />
            </Field>
            {groups.length ? (
              <Field label="Into">
                <Select name="group" defaultValue="" search={false}>
                  <option value="">The main score</option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : null}
          </ActionForm>
        </DialogContent>
      </Dialog>
    </>
  );
}
