"use client";

import { useEffect, useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { PressButton, answerOf, refused } from "@/components/shell/answers";
import { Checkbox } from "@/packages/brand/react/Choice";
import { Button } from "@/packages/brand/react/controls";
import { Drawer, DrawerHeader } from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { List, ListItem } from "@/packages/brand/react/List";
import { Alert } from "@/packages/brand/react/Notice";
import { toast } from "@/packages/brand/react/Toaster";
import type { EmailDocument } from "@/lib/design/document";
import { SUBJECT_REFUSE } from "@/lib/studio/words";
import { PracticeAiLine } from "@/components/ai/PracticeAiInEditors";
import { useAttempt } from "./attempt";

type Pair = { subject: string; preview: string };

/** Nothing is saved until the person saves, except Test these two, which says so. */
export function SuggestSubjects({
  document,
  subject,
  suggest,
  test,
  onUse,
}: {
  document: EmailDocument;
  subject: string;
  suggest: (input: { document: EmailDocument; subject: string; attempt?: string }) => Promise<ActionState & { subjects?: Pair[]; attempt?: string; keepAttempt?: boolean }>;
  test?: (first: string, second: string) => Promise<ActionState>;
  onUse: (pair: Pair) => void;
}) {
  const [open, setOpen] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pairs, setPairs] = useState<Pair[]>([]);
  const [ticked, setTicked] = useState<number[]>([]);
  // One ask's id, kept while its outcome is unknown; the email or its subject changed is a new ask.
  const { attempt, renew, answered } = useAttempt();
  useEffect(() => renew(), [document, subject, renew]);
  const run = async () => {
    setWorking(true);
    setError(null);
    setTicked([]);
    // An ask that never got through comes back naming no attempt, so the id is kept and the next press finds the first's.
    const done = await answerOf(suggest({ document, subject, attempt }));
    setWorking(false);
    answered(done);
    if (done.error || !done.subjects) setError(refused(done, SUBJECT_REFUSE.failed));
    else setPairs(done.subjects);
  };
  const use = (pair: Pair) => {
    onUse(pair);
    toast("The subject and its preview line are in. Save to keep them.", { tone: "success" });
    setOpen(false);
  };
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        onClick={() => {
          setOpen(true);
          if (!pairs.length) void run();
        }}
      >
        <Icon name="sparkles" />
        Suggest subject lines
      </Button>
      <Drawer open={open} onClose={() => setOpen(false)} size="md">
        <DrawerHeader title="Subject lines" />
        <div className="growth-stack growth-sheet-body">
          <p className="growth-muted">{test ? "Each passed the subject checks. Use one, or tick two to test them against each other." : "Each passed the subject checks. Use one."}</p>
          {error ? (
            <Alert tone="danger" live="assertive">
              {error}
            </Alert>
          ) : null}
          {working ? <p className="growth-muted">Suggesting…</p> : null}
          {pairs.length ? <PracticeAiLine /> : null}
          {pairs.length ? (
            <List label="Suggested subject lines">
              {pairs.map((p, i) => (
                <ListItem
                  key={`${p.subject}:${i}`}
                  title={p.subject}
                  sub={p.preview}
                  wrap
                  lead={test ? <Checkbox aria-label={`Tick "${p.subject}" to test`} checked={ticked.includes(i)} onCheckedChange={(on) => setTicked((t) => (on ? [...t, i].slice(-2) : t.filter((x) => x !== i)))} /> : undefined}
                  trail={
                    <Button type="button" size="sm" onClick={() => use(p)}>
                      Use
                    </Button>
                  }
                />
              ))}
            </List>
          ) : null}
          <div className="growth-actions">
            {test ? (
              <PressButton
                type="button"
                variant="primary"
                disabled={ticked.length !== 2}
                onPress={async () => {
                  const [a, b] = ticked.map((i) => pairs[i]!);
                  onUse(a!);
                  const done = await answerOf(test(a!.subject, b!.subject));
                  toast(done.error ?? done.notice ?? "Two subjects will be tested.", { tone: done.error ? "danger" : "success" });
                  if (!done.error) setOpen(false);
                }}
              >
                Test these two
              </PressButton>
            ) : null}
            <Button type="button" loading={working} loadingLabel="Suggesting…" onClick={() => void run()}>
              Suggest again
            </Button>
          </div>
        </div>
      </Drawer>
    </>
  );
}
