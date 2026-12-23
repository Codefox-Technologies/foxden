"use client";

import { ActionForm, answerOf, refused } from "@/components/shell/answers";
import { Icon } from "@/packages/brand/react/icons";
import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { RadioGroup } from "@/packages/brand/react/Choice";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { Segmented } from "@/packages/brand/react/Filter";
import { PreviewFrame } from "@/packages/brand/react/PreviewFrame";
import { toast } from "@/packages/brand/react/Toaster";
import type { DraftActionState } from "@/app/(app)/studio/actions";
import { useAttempt } from "./attempt";
import { useSeenFirst } from "./sighting";

type Run = (prev: DraftActionState, form: FormData) => Promise<DraftActionState>;

/** `head` sits on the toggle's line. */
export function DraftPreview({ html, name, head, address, visitor = false }: { html: string; name: string; head?: ReactNode; /** Shown in a browser's bar, for a page. */ address?: string; /** A page is seen by a visitor, an email by a reader. */ visitor?: boolean }) {
  const [device, setDevice] = useState<"desktop" | "phone">("desktop");
  return (
    <div className="growth-stack">
      <div className="growth-draft-email-head">
        {head ?? <span />}
        <Segmented
          label="Shown on"
          size="sm"
          value={device}
          onValueChange={(v) => setDevice(v as "desktop" | "phone")}
          options={[
            { value: "desktop", label: "Desktop" },
            { value: "phone", label: "Phone" },
          ]}
        />
      </div>
      <PreviewFrame html={html} device={device} height={760} title={`${name}, as a ${visitor ? "visitor" : "reader"} would see it`} {...(address ? { address } : {})} />
    </div>
  );
}

export function DraftChoices({
  subjects,
  use,
  again,
  discard,
  restore,
  againOf,
  inbox,
  uses,
  hidden,
}: {
  subjects: Array<{ subject: string; preview: string }>;
  /** The ways out for this draft's kind and place, the first primary; an email's two by default. */
  uses?: Array<{ as: string; label: string }>;
  /** Fields the use carries (a journey's revision). */
  hidden?: Record<string, string>;
  use: Run;
  again: Run | null;
  discard: () => Promise<DraftActionState>;
  restore: () => Promise<DraftActionState>;
  againOf: string;
  /**
   * Foxden Admin's suite inbox: the browser lets Admin see it before Draft again reads material as the
   * person.
   */
  inbox?: string;
}) {
  const router = useRouter();
  const { attempt, answered } = useAttempt();
  const seenFirst = useSeenFirst(inbox);
  const go = (state: DraftActionState) => {
    if (state.href) router.push(state.href);
  };
  const [discarding, setDiscarding] = useState(false);
  return (
    <div className="growth-stack">
      {/* A block's draft is used in the builder: no empty form. */}
      {uses && uses.length === 0 ? null : (
      <ActionForm action={use} onSuccess={go}>
        <div className="growth-stack">
          {subjects.length ? (
            <RadioGroup
              name="subject"
              legend="Subject line"
              defaultValue="1"
              options={subjects.map((s, i) => ({ value: String(i + 1), label: s.subject, description: s.preview || undefined }))}
            />
          ) : null}
          {Object.entries(hidden ?? {}).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          <div className="growth-actions">
            {/* One form, so the subject chosen goes with either way out: the pressed button names which. */}
            {(uses ?? [
              { as: "campaign", label: "Make it an email" },
              { as: "template", label: "Save as a template" },
            ]).map((u, i) => (
              <button key={u.as} type="submit" name="as" value={u.as} className={buttonClass({ variant: i === 0 ? "primary" : "secondary" })}>
                {u.label}
              </button>
            ))}
          </div>
        </div>
      </ActionForm>
      )}
      <div className="growth-actions">
        {again ? (
          <ActionForm
            action={again}
            onSubmit={seenFirst}
            onSuccess={(state) => {
              answered(state);
              go(state);
            }}
            onError={(state) => {
        refused(state);
        answered(state);
      }}
            footer={<SubmitButton className={buttonClass({ variant: "secondary" })} pendingLabel="Drafting, about half a minute…">Draft again</SubmitButton>}
          >
            <input type="hidden" name="again_of" value={againOf} />
            <input type="hidden" name="attempt" value={attempt} />
          </ActionForm>
        ) : null}
        <Button
          variant="ghost"
          loading={discarding}
          onClick={async () => {
            setDiscarding(true);
            const done = await answerOf(discard());
            setDiscarding(false);
            if (done.error) {
              toast(done.error, { tone: "danger" });
              return;
            }
            toast("Draft discarded.", {
              action: {
                label: "Undo",
                onClick: async () => {
                  const back = await answerOf(restore());
                  toast(back.error ?? "Draft restored.", { tone: back.error ? "danger" : "success" });
                  router.refresh();
                },
              },
            });
            router.refresh();
          }}
        >
          <Icon name="trash" /> Discard
        </Button>
      </div>
    </div>
  );
}

export function RestoreDraft({ restore }: { restore: () => Promise<DraftActionState> }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant="primary"
      loading={busy}
      onClick={async () => {
        setBusy(true);
        const done = await answerOf(restore());
        setBusy(false);
        toast(done.error ?? "Draft restored.", { tone: done.error ? "danger" : "success" });
        router.refresh();
      }}
    >
      Restore
    </Button>
  );
}
