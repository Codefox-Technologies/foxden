"use client";

import { useState } from "react";
import NextLink from "next/link";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Segmented } from "@/packages/brand/react/Filter";
import { Icon } from "@/packages/brand/react/icons";
import { Link } from "@/packages/brand/react/Link";
import { toastError } from "@/packages/brand/react/Toaster";
import { PAGE_TEST_WORDS } from "@/lib/pages/words";
import "./pages.css";

/** A is the page itself, B to D their own drafts. While the test runs, its variants are frozen. */
export function VariantBar({ pageId, letters, current, running, add, remove }: { pageId: string; letters: readonly string[]; current: string; running: boolean; add: (() => Promise<ActionState>) | null; remove: (() => Promise<ActionState>) | null }) {
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const href = (letter: string) => `/pages/${pageId}/edit${letter === "A" ? "" : `?variant=${letter}`}`;
  if (running) {
    return (
      <div className="growth-variant-bar" role="region" aria-label="The page's test">
        <p className="growth-variant-bar-note">The page&apos;s test is running: its variants are kept as they went live. You are changing the page&apos;s own draft, and publishing it ends the test.</p>
        <Link asChild>
          <NextLink href={`/pages/${pageId}#test`}>See the test</NextLink>
        </Link>
      </div>
    );
  }
  return (
    <div className="growth-variant-bar" role="region" aria-label="The page's test">
      <Segmented
        label="Variant"
        size="sm"
        variant="underline"
        current="page"
        value={current}
        options={letters.map((l) => ({ value: l, label: l === "A" ? "A, the page" : l, href: href(l) }))}
      />
      <div className="growth-actions">
        {add ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            loading={busy}
            loadingLabel="Adding…"
            onClick={async () => {
              setBusy(true);
              try {
                const done = await answerOf(add());
                if (done?.error) toastError("No variant added", done.error);
              } finally {
                setBusy(false);
              }
            }}
          >
            <Icon name="plus" />
            Add a variant
          </Button>
        ) : null}
        {remove ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() =>
              void confirm({ title: `Take out variant ${current}?`, message: "Its draft goes with it.", confirmLabel: "Take it out" }).then(async (ok) => {
                if (!ok) return;
                const done = await answerOf(remove());
                if (done?.error) toastError("Not taken out", done.error);
              })
            }
          >
            Take {current} out
          </Button>
        ) : null}
        <Link asChild>
          <NextLink href={`/pages/${pageId}#test`}>The test</NextLink>
        </Link>
      </div>
      <p className="growth-variant-bar-note">{current === "A" ? "Variant A is the page itself: its draft is the page's draft." : PAGE_TEST_WORDS.howSplit}</p>
    </div>
  );
}
