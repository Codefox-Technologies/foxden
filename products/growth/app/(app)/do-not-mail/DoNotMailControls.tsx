"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm, answerOf } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/packages/brand/react/Dialog";
import { FilterMenu } from "@/packages/brand/react/Filter";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input, SearchInput } from "@/packages/brand/react/inputs";
import { RowActions } from "@/packages/brand/react/RowActions";
import { Count } from "@/packages/brand/react/ToolbarBand";
import { toast } from "@/packages/brand/react/Toaster";
import { useDebounced } from "@/packages/brand/react/use-debounced";
import type { SuppressState } from "./actions";

export function AddSuppression({ action }: { action: (prev: SuppressState, form: FormData) => Promise<SuppressState> }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button variant="primary" onClick={() => setOpen(true)}>
        <Icon name="ban" /> Add an address
      </Button>
      <DialogContent size="md" closeLabel="Close">
        <DialogTitle>Add an address</DialogTitle>
        <DialogDescription>It is never mailed from now on, on any topic. A contact with it stays a contact.</DialogDescription>
    <ActionForm
      action={action}
      messageAt="end"
      onSuccess={(state, form) => {
        toast(state.notice ?? "Added", { tone: "success" });
        form.reset();
        setOpen(false);
      }}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Adding…">
            <Icon name="ban" /> Never mail this address
          </SubmitButton>
        </>
      }
    >
      <div className="growth-stack">
        <Field label="Email address" hint="Any address, a contact's or not." required>
          <Input name="email" type="email" required autoComplete="off" spellCheck={false} />
        </Field>
        <Field label="Why" hint="Kept beside the address, for example: asked by phone not to be mailed.">
          <Input name="note" maxLength={500} autoComplete="off" />
        </Field>
      </div>
    </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

export function DoNotMailFilters({ q, reason, reasons, matching }: { q: string; reason: string; reasons: Array<{ value: string; label: string; hint: string }>; matching?: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [query, setQuery] = useState(q);
  const settled = useDebounced(query, 300);
  const replace = (next: Record<string, string>) => {
    const qs = new URLSearchParams(searchParams);
    for (const k of ["after", "before", "at"]) qs.delete(k);
    for (const [k, v] of Object.entries(next)) {
      if (v) qs.set(k, v);
      else qs.delete(k);
    }
    const s = qs.toString();
    router.replace(s ? `${pathname}?${s}` : pathname);
  };
  useEffect(() => {
    if (settled.trim() !== q) replace({ q: settled.trim() });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a settled change of the box moves the address
  }, [settled]);
  return (
    <>
      <SearchInput aria-label="Search addresses" placeholder="Search addresses" value={query} onValueChange={setQuery} />
      {/* The band's last control: its panel ends at the button, inside the table's frame, not at the window's edge. */}
      <FilterMenu facets={[{ name: "reason", label: "Why", options: reasons }]} defaultValue={{ reason }} onValueChange={replace} align="end" />
      <span role="status">{matching ? <Count>{matching}</Count> : null}</span>
    </>
  );
}

export function SuppressionActions({ email, reason, canRemove, remove }: { email: string; reason: string; canRemove: boolean; remove: (email: string) => Promise<ActionState> }) {
  const serious = reason === "bounced" || reason === "complained";
  return (
    <RowActions
      label={`Actions for ${email}`}
      actions={[
        { label: "Find the contact", icon: <Icon name="search" />, href: `/contacts?q=${encodeURIComponent(email)}` },
        {
          label: "Take off the list",
          icon: <Icon name="undo-2" />,
          tone: "danger",
          hidden: !canRemove,
          confirm: {
            title: `Mail ${email} again?`,
            message: serious
              ? reason === "bounced"
                ? "This address bounced: mail to it did not arrive. Sending to it again hurts how your mail is delivered to everyone. Take it off only if you know the address works now."
                : "This person marked your mail as spam. Mailing them again risks your mail being blocked. Take it off only if they asked you to."
              : "It may be mailed again on the topics it is subscribed to, and added to outreach again.",
            confirmLabel: "Take it off",
          },
          run: async () => {
            const done = await answerOf(remove(email));
            if (done.notice) toast(done.notice, { tone: "success" });
            return done;
          },
        },
      ]}
    />
  );
}
