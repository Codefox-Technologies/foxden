"use client";

import { useState } from "react";
import { answerOf, refused } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { Drawer, DrawerHeader } from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { Alert } from "@/packages/brand/react/Notice";
import { PracticeAiLine } from "@/components/ai/PracticeAiInEditors";
import { toast } from "@/packages/brand/react/Toaster";
import type { PageDocument } from "@/lib/pages/document";
import { HELPER_REFUSE } from "@/lib/studio/words";
import "./studio.css";

type Pair = { title: string; description: string };

/** Nothing is kept until the page is saved. */
export function SuggestPageWords({ document, suggest, onUse }: { document: PageDocument; suggest: (input: { document: PageDocument }) => Promise<{ error?: string; pairs?: Pair[] }>; onUse: (pair: Pair) => void }) {
  const [open, setOpen] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pairs, setPairs] = useState<Pair[]>([]);
  const run = async () => {
    setWorking(true);
    setError(null);
    const done = await answerOf(suggest({ document }));
    setWorking(false);
    if (done.error || !done.pairs) setError(refused(done, HELPER_REFUSE.failed));
    else setPairs(done.pairs);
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
        Suggest a title and description
      </Button>
      <Drawer open={open} onClose={() => setOpen(false)} size="md">
        <DrawerHeader title="Title and description" subtitle="Five for the page as it stands, as a search result shows them." />
        <div className="growth-stack growth-sheet-body">
          {error ? (
            <Alert tone="danger" live="assertive">
              {error}
            </Alert>
          ) : null}
          {working ? <p className="growth-muted">Suggesting…</p> : null}
          {pairs.length ? <PracticeAiLine /> : null}
          {pairs.length ? (
            // Whole: a list row would cut the description short.
            <ul className="growth-finding-list" aria-label="Suggested titles and descriptions">
              {pairs.map((p, i) => (
                <li key={`${p.title}:${i}`} className="growth-draft-search growth-draft-search-row">
                  <span className="growth-draft-search-title">{p.title}</span>
                  <span className="growth-draft-search-line">{p.description}</span>
                  <Button
                    type="button"
                    size="sm"
                    aria-label={`Use "${p.title}"`}
                    onClick={() => {
                      onUse(p);
                      toast("The title and description are in. Save to keep them.", { tone: "success" });
                      setOpen(false);
                    }}
                  >
                    Use
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="growth-actions">
            <Button type="button" loading={working} loadingLabel="Suggesting…" onClick={() => void run()}>
              Suggest again
            </Button>
          </div>
        </div>
      </Drawer>
    </>
  );
}
