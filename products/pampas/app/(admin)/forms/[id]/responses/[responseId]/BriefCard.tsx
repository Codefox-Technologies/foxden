"use client";

import { useState, useTransition } from "react";
import { Button, Card } from "@/packages/brand/react/controls";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { copyText } from "@/packages/brand/react/copy";
import { Icon } from "@/packages/brand/react/icons";
import { MachineLine } from "@/packages/brand/react/MachineLine";
import { Alert, Insight } from "@/packages/brand/react/Notice";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { isRedirect } from "@/packages/brand/react/toast-store";
// Type-only from brief.ts (erased at build time); the VALUES come from the
// import-free shape module so the server pipeline stays out of this bundle.
import type { BriefArtifact, BriefResult } from "@/lib/ai/brief";
import { BRIEF_HEADINGS, BRIEF_SECTIONS } from "@/lib/ai/brief-shape";
import { GATEWAY_REFUSAL_WORDS, isGatewayRefusal } from "@/lib/ai/words";
import { AdminUsageLink } from "@/components/AdminUsageLink";
import { renderSafeMarkdown } from "@/lib/markdown/render";
import type { AttachBriefResult } from "./actions";
import { madeInApp } from "@/packages/brand/react/made-in-app";

type ReadyBrief = Extract<BriefResult, { status: "ready" }>;
type RunBrief = (force?: boolean) => Promise<BriefResult>;
type AttachBrief = () => Promise<AttachBriefResult>;

/** attachBriefToFennecAction's refusal codes, said in words. */
const ATTACH_REFUSAL_WORDS: Record<string, string> = {
  brief_unavailable: "The brief is not available right now. Try again later.",
  response_not_submitted: "Only a submitted response can be attached.",
  attach_failed: "The brief could not be added to the lead. Try again.",
};

/** The card shows the RAW artifact; only the Markdown export escapes. */
function BriefSections({ artifact }: { artifact: BriefArtifact }) {
  return (
    <div className="grid gap-4">
      {BRIEF_SECTIONS.map((key) => {
        const section = artifact[key];
        return (
          <section key={key} className="grid gap-1">
            <h3 className="font-semibold">{BRIEF_HEADINGS[key]}</h3>
            {section.text ? <div className="prose-safe">{renderSafeMarkdown(section.text)}</div> : null}
            {section.claims.length > 0 ? (
              <ul className="grid gap-3">
                {section.claims.map((claim, index) => (
                  <li key={`${claim.responseId}-${claim.fieldKey}-${index}`} className="grid gap-1">
                    <div className="prose-safe">{renderSafeMarkdown(claim.text)}</div>
                    {claim.quote ? <blockquote className="border-l-2 border-border pl-3 text-muted">{claim.quote}</blockquote> : null}
                    {/* The cited answer: an id and a field key someone could look up. */}
                    <code className="font-mono text-xs text-muted">{claim.responseId} / {claim.fieldKey}</code>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

export function BriefCard({
  unavailableReason,
  adminUsageUrl,
  runBrief,
  attachBrief,
}: {
  unavailableReason?: string;
  /** Admin → AI, linked beside Admin's refusal. */
  adminUsageUrl?: string | null;
  runBrief: RunBrief;
  attachBrief?: AttachBrief;
}) {
  const [result, setResult] = useState<ReadyBrief>();
  const [error, setError] = useState<string>();
  const [refused, setRefused] = useState(false);
  const [pending, startTransition] = useTransition();

  function run(force = false) {
    setError(undefined);
    setRefused(false);
    startTransition(async () => {
      try {
        const next = await runBrief(force);
        if (next.status === "ready") {
          setResult(next);
          return;
        }
        // Admin's refusal, said as itself: a retry here changes nothing.
        const refusal = isGatewayRefusal(next.reason);
        const reason = isGatewayRefusal(next.reason) ? GATEWAY_REFUSAL_WORDS[next.reason] : "This submission could not be briefed right now. Try again later.";
        setError(reason);
        setRefused(refusal);
        toastError("Could not brief this submission", reason);
      } catch (err) {
        if (isRedirect(err)) throw err;
        setError("The brief could not be generated. Try again.");
        toastError("Could not brief this submission", err);
      }
    });
  }

  async function copyMarkdown() {
    if (!result) return;
    if (await copyText(result.markdown)) toast("Brief copied as Markdown", { tone: "success" });
    else toast("Could not copy the brief", { tone: "danger" });
  }

  function attach() {
    if (!attachBrief) return;
    startTransition(async () => {
      try {
        const attached = await attachBrief();
        if (attached.ok) madeInApp({ app: "fennec", says: "Brief attached to the lead" });
        else toastError("Could not attach the brief to the lead in Customers", ATTACH_REFUSAL_WORDS[attached.reason] ?? attached.reason);
      } catch (err) {
        if (isRedirect(err)) throw err;
        toastError("Could not attach the brief to the lead in Customers", err);
      }
    });
  }

  return (
    <Card>
      <CardHeader
        title="AI brief"
        subtitle={unavailableReason ?? "Turn this submission into a cited discovery brief."}
        actions={unavailableReason ? undefined : (
          <Button type="button" leading={<Icon name="sparkles" />} loading={pending && !result} loadingLabel="Briefing…" disabled={pending} onClick={() => run(Boolean(result))}>
            {result ? "Run again" : "Brief this submission"}
          </Button>
        )}
      />
      {error || result ? (
        <CardBody className="grid gap-4">
          {error ? (
            <Alert tone="danger" size="sm" live="assertive">
              {error}
              {refused && adminUsageUrl ? <>{" "}<AdminUsageLink href={adminUsageUrl} /></> : null}
            </Alert>
          ) : null}
          {result ? (
            <Insight
              provenance={
                <MachineLine by="Machine written" icon={<Icon name="sparkles" />}>
                  from this response&apos;s answers{result.cached ? ", the brief saved for it" : ""}
                </MachineLine>
              }
              action={
                <>
                  <Button type="button" size="sm" leading={<Icon name="copy" />} disabled={pending} onClick={() => void copyMarkdown()}>
                    Copy as Markdown
                  </Button>
                  {attachBrief ? (
                    <Button type="button" size="sm" loading={pending} loadingLabel="Attaching…" onClick={attach}>Attach to its lead</Button>
                  ) : null}
                </>
              }
            >
              {result.malformed ? <p>The model did not return a usable brief.</p> : null}
              <BriefSections artifact={result.artifact} />
              {result.dropped > 0 ? (
                <p>
                  {result.dropped} {result.dropped === 1 ? "claim was" : "claims were"} dropped because {result.dropped === 1 ? "it was" : "they were"} not supported by a cited answer.
                </p>
              ) : null}
            </Insight>
          ) : null}
        </CardBody>
      ) : null}
    </Card>
  );
}
