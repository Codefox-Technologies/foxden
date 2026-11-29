"use client";

import NextLink from "next/link";
import { useState, useTransition } from "react";
import { Button } from "@/packages/brand/react/controls";
import { SubHead } from "@/packages/brand/react/Card";
import { Alert, Insight } from "@/packages/brand/react/Notice";
import { MachineLine } from "@/packages/brand/react/MachineLine";
import { Link } from "@/packages/brand/react/Link";
import { List, ListItem } from "@/packages/brand/react/List";
import { Icon } from "@/packages/brand/react/icons";
import { toastError } from "@/packages/brand/react/Toaster";
import { isRedirect } from "@/packages/brand/react/toast-store";
import type { SummariseResult, SummaryArtifact } from "@/lib/ai/summarise";
import { GATEWAY_REFUSAL_WORDS, isGatewayRefusal } from "@/lib/ai/words";
import { AdminUsageLink } from "@/components/AdminUsageLink";
import { renderSafeMarkdown } from "@/lib/markdown/render";

type RunSummary = (force?: boolean) => Promise<SummariseResult>;
type ReadySummary = Extract<SummariseResult, { status: "ready" }>;

function Claims({ formId, title, claims }: { formId: string; title: string; claims: SummaryArtifact["themes"] }) {
  if (claims.length === 0) return null;
  return (
    <>
      <SubHead>{title}</SubHead>
      {/* The model's words are markdown prose, so a list of passages rather than one-line List rows. */}
      <ul aria-label={title} className="space-y-3">
        {claims.map((claim, index) => (
          <li key={`${claim.responseId}-${claim.fieldKey}-${index}`}>
            <div className="prose-safe">{renderSafeMarkdown(claim.text)}</div>
            {claim.quote ? <blockquote><q>{claim.quote}</q></blockquote> : null}
            <Link asChild><NextLink href={`/forms/${formId}/responses/${claim.responseId}`}>View cited response</NextLink></Link>
          </li>
        ))}
      </ul>
    </>
  );
}

function Artifact({ formId, result }: { formId: string; result: ReadySummary }) {
  const { artifact } = result;
  if (result.empty) return <p>No responses match this filter.</p>;
  return (
    <>
      {result.malformed ? <p>The model did not return a usable summary.</p> : null}
      <Claims formId={formId} title="Themes" claims={artifact.themes} />
      <Claims formId={formId} title="Outliers" claims={artifact.outliers} />
      {artifact.perQuestion.length > 0 ? (
        <>
          <SubHead>By question</SubHead>
          <List label="By question" variant="striped">
            {artifact.perQuestion.map((item, index) => (
              <ListItem key={`${item.fieldKey}-${index}`} wrap title={item.fieldKey} sub={renderSafeMarkdown(item.text)} />
            ))}
          </List>
        </>
      ) : null}
      {artifact.nps ? (
        <>
          <SubHead>NPS</SubHead>
          <div>{renderSafeMarkdown(artifact.nps.text)}</div>
        </>
      ) : null}
      {result.dropped > 0 ? (
        <p>
          {result.dropped} {result.dropped === 1 ? "claim was" : "claims were"} dropped because {result.dropped === 1 ? "it was" : "they were"} not supported by a cited answer.
        </p>
      ) : null}
    </>
  );
}

/**
 * The written summary of the filtered responses, as the library says a
 * machine's words are drawn: an `Insight` with its provenance once there is a
 * summary, an `Alert` before it and when it cannot run. Member-facing words
 * never name an environment variable; `adminNote` is the administrator's line
 * that may.
 */
export function AiSummaryCard({
  formId,
  unavailableReason,
  adminNote,
  adminUsageUrl,
  runSummary,
}: {
  formId: string;
  unavailableReason?: string;
  /** Shown to an administrator under the reason: how to turn it on. */
  adminNote?: string;
  /** Admin → Usage, linked beside Admin's refusal. */
  adminUsageUrl?: string | null;
  runSummary: RunSummary;
}) {
  const [result, setResult] = useState<ReadySummary>();
  const [error, setError] = useState<string>();
  const [refused, setRefused] = useState(false);
  const [pending, startTransition] = useTransition();

  function run(force = false) {
    setError(undefined);
    setRefused(false);
    startTransition(async () => {
      try {
        const next = await runSummary(force);
        if (next.status === "ready") {
          setResult(next);
          return;
        }
        // Admin's refusal, said as itself: a retry here changes nothing.
        const refusal = isGatewayRefusal(next.reason);
        const reason = isGatewayRefusal(next.reason) ? GATEWAY_REFUSAL_WORDS[next.reason] : "The summary is unavailable right now. Try again later.";
        setError(reason);
        setRefused(refusal);
        toastError("Could not summarise the responses", reason);
      } catch (err) {
        if (isRedirect(err)) throw err;
        setError("The summary could not be generated. Try again.");
        toastError("Could not summarise the responses", err);
      }
    });
  }

  const button = (
    <Button type="button" size="sm" disabled={pending} onClick={() => run(Boolean(result))}>
      <Icon name="sparkles" />
      {pending ? "Summarising…" : result?.cached ? "Re-run summary" : result ? "Run again" : "Summarise responses"}
    </Button>
  );

  return (
    <section aria-label="AI summary" className="space-y-3">
      {unavailableReason ? (
        <Alert title="No written summary here" tone="info" role="note" live="off">
          {unavailableReason}
          {adminNote ? <p>{adminNote}</p> : null}
        </Alert>
      ) : result ? (
        <Insight
          icon={<Icon name="sparkles" />}
          title="AI summary"
          provenance={(
            <MachineLine by="AI summary">
              {result.cached ? "a cached summary of " : "from "}{result.responses} {result.responses === 1 ? "response" : "responses"} in this filter, each claim citing one
            </MachineLine>
          )}
          action={button}
        >
          <Artifact formId={formId} result={result} />
        </Insight>
      ) : (
        <Alert title="AI summary" role="note" live="off" icon={<Icon name="sparkles" />} action={button}>
          Find cited themes, outliers and question-level observations in the filtered responses.
        </Alert>
      )}
      {error ? (
        <Alert tone="danger" live="assertive">
          {error}
          {refused && adminUsageUrl ? <>{" "}<AdminUsageLink href={adminUsageUrl} /></> : null}
        </Alert>
      ) : null}
    </section>
  );
}
