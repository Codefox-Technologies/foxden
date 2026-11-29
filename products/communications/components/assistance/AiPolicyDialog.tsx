"use client";
import { useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "@/packages/brand/react/Dialog";
import { ApiError, errorMessage, write } from "@/lib/client/api";
import type { AiPolicy } from "@/lib/client/types";
import { AI_BLOCKED_WORDS, autoNeedsEvaluationWords, evaluationLapsesOn } from "@/lib/ai/reasons";
import { Select } from "@/packages/brand/react/controls";
import { Checkbox } from "@/packages/brand/react/Choice";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { formatDate } from "@codefox/shared/format";
export function AiPolicyDialog({
  policy,
  inboxName,
  userId,
  close,
  updated,
}: {
  policy: AiPolicy;
  inboxName: string;
  userId: string;
  close: () => void;
  updated: () => void;
}) {
  const mounted = useRef(true);
  const [revision] = useState(policy.revision);
  const [mode, setMode] = useState(policy.mode);
  const [agentName, setAgentName] = useState(policy.agentName);
  const [handoffMessage, setHandoffMessage] = useState(policy.handoffMessage);
  const [autoDailyLimit, setAutoDailyLimit] = useState(
    String(policy.autoDailyLimit),
  );
  const [autoConversationGuard, setAutoConversationGuard] = useState(
    String(policy.autoConversationGuard),
  );
  const [socialReply, setSocialReply] = useState(policy.socialReply);
  const [socialLine, setSocialLine] = useState(policy.socialLine);
  const [clarifyOnce, setClarifyOnce] = useState(policy.clarifyOnce);
  const [conversational, setConversational] = useState(policy.conversational);
  const [answerAfterHandoff, setAnswerAfterHandoff] = useState(
    policy.answerAfterHandoff,
  );
  const [stillWaitingLine, setStillWaitingLine] = useState(
    policy.stillWaitingLine,
  );
  const [closerLine, setCloserLine] = useState(policy.closerLine);
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return (
    <Dialog open onClose={close}>
      <DialogContent className="ai-policy-dialog" closeLabel="Close AI settings">
      <DialogTitle>AI settings</DialogTitle>
      <p>{inboxName} inbox · Changes apply to everyone in this inbox.</p>
      {policy.aiBlocked && (
        <p className="ai-notice">
          Drafts and Auto stay off until AI is available. {AI_BLOCKED_WORDS[policy.aiBlocked]}
        </p>
      )}
      {policy.aiSource === "admin" && (
        <p className="fx-hint">
          AI runs through Foxden Admin: it chooses the model for each tier and
          sets Culpeo&apos;s limits.{" "}
          {policy.adminUsageUrl && (
            <a href={policy.adminUsageUrl} target="_blank" rel="noreferrer">
              Open Admin → AI
            </a>
          )}
        </p>
      )}
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy) return;
          setBusy(true);
          setError("");
          try {
            await write(
              `/inboxes/${policy.inboxId}/ai-policy`,
              {
                mode,
                expectedRevision: revision,
                ...(mode === "auto"
                  ? {
                      agentName,
                      handoffMessage,
                      autoDailyLimit: Number(autoDailyLimit),
                      autoConversationGuard: Number(autoConversationGuard),
                      acknowledged,
                      socialReply,
                      socialLine,
                      clarifyOnce,
                      conversational,
                      answerAfterHandoff,
                      stillWaitingLine,
                      closerLine,
                    }
                  : {}),
              },
              "PATCH",
              { "X-Communications-User": userId },
            );
            toast(`AI settings saved for ${inboxName}.`, { tone: "success" });
            if (mounted.current) {
              updated();
              close();
            }
          } catch (error) {
            const said =
              error instanceof ApiError && error.code === "ai_policy_changed"
                ? `${errorMessage(error)} Close and reopen settings to load the latest values.`
                : error;
            toastError(`Could not save AI settings for ${inboxName}`, said);
            if (mounted.current) setError(errorMessage(said));
          } finally {
            if (mounted.current) setBusy(false);
          }
        }}
      >
        <label>
          Assistance mode
          <Select
            value={mode}
            disabled={busy}
            onChange={(e) => setMode(e.target.value as AiPolicy["mode"])}
          >
            <option value="off">Off</option>
            <option value="draft" disabled={!!policy.aiBlocked}>
              Drafts for human review
            </option>
            <option value="auto" disabled={!!policy.aiBlocked}>
              Auto: the agent answers inside the evidence policy
            </option>
          </Select>
        </label>
        {mode === "auto" && (
          <div>
            <label>
              Agent name
              <input
                className="fx-input"
                maxLength={60}
                required
                value={agentName}
                disabled={busy}
                onChange={(e) => setAgentName(e.target.value)}
              />
            </label>
            <label>
              Handoff message
              <textarea
                className="fx-textarea"
                maxLength={500}
                rows={3}
                required
                value={handoffMessage}
                disabled={busy}
                onChange={(e) => setHandoffMessage(e.target.value)}
              />
            </label>
            <label>
              Auto daily limit
              <input
                className="fx-input"
                type="number"
                min="1"
                max="200"
                required
                value={autoDailyLimit}
                disabled={busy}
                onChange={(e) => setAutoDailyLimit(e.target.value)}
              />
            </label>
            <label>
              Replies per conversation per day
              <input
                className="fx-input"
                type="number"
                min="1"
                max="50"
                required
                value={autoConversationGuard}
                disabled={busy}
                onChange={(e) => setAutoConversationGuard(e.target.value)}
              />
            </label>
            <h3>Conversation</h3>
            <Checkbox
              checked={socialReply}
              disabled={busy}
              onCheckedChange={setSocialReply}
              label="Reply to greetings and small talk"
            />
            {socialReply && (
              <>
                <label>
                  Small-talk reply line
                  <textarea
                    className="fx-textarea"
                    maxLength={300}
                    rows={2}
                    required
                    value={socialLine}
                    disabled={busy}
                    onChange={(e) => setSocialLine(e.target.value)}
                  />
                </label>
                <p className="fx-hint">
                  {"{agent}"} becomes the agent&apos;s name.
                </p>
              </>
            )}
            <Checkbox
              checked={conversational}
              disabled={busy}
              onCheckedChange={setConversational}
              label="Converse: answer warmly, ask follow-ups, hand off only when needed"
            />
            {conversational ? (
              <p className="fx-hint">
                Facts still come only from approved sources, with citations. Between answers the agent talks in its own
                words (no numbers, links or addresses), and hands off when the visitor asks for a person or after three
                conversational replies in a row.
              </p>
            ) : (
              <Checkbox
                checked={clarifyOnce}
                disabled={busy}
                onCheckedChange={setClarifyOnce}
                label="Ask one clarifying question before handing off"
              />
            )}
            <Checkbox
              checked={answerAfterHandoff}
              disabled={busy}
              onCheckedChange={setAnswerAfterHandoff}
              label="Keep answering while a person is on the way"
            />
            {answerAfterHandoff && (
              <label>
                Still-waiting line
                <textarea
                  className="fx-textarea"
                  maxLength={300}
                  rows={2}
                  required
                  value={stillWaitingLine}
                  disabled={busy}
                  onChange={(e) => setStillWaitingLine(e.target.value)}
                />
              </label>
            )}
            <label>
              Closing line
              <input
                className="fx-input"
                maxLength={120}
                value={closerLine}
                disabled={busy}
                onChange={(e) => setCloserLine(e.target.value)}
              />
            </label>
            <p className="fx-hint">
              Closing line after an answer, empty for none.
            </p>
            <p className="fx-hint">
              The &lsquo;working…&rsquo; line the visitor sees while the agent
              checks the sources is set in the embed settings.
            </p>
            {policy.mode === "auto" && (
              <p>
                Auto · {policy.autoStatus} · {policy.autoUsedToday} of{" "}
                {policy.autoDailyLimit} agent replies used today (UTC).
              </p>
            )}
            <p className="fx-hint">
              {policy.evaluation
                ? policy.evaluation.model
                  ? `Evaluation on record: ${policy.evaluation.passed}/${policy.evaluation.cases} passed with ${policy.evaluation.model} via ${policy.evaluation.provider} on ${new Date(policy.evaluation.ranAt).toLocaleDateString()}.`
                  : `Evaluation on record: ${policy.evaluation.passed}/${policy.evaluation.cases} passed on ${formatDate(policy.evaluation.ranAt)} (${policy.evaluation.provider}).`
                : autoNeedsEvaluationWords(policy.evaluationWindowDays)}
              {policy.evaluation &&
                ` It counts for ${policy.evaluationWindowDays} days: Auto stays available until ${formatDate(evaluationLapsesOn(policy.evaluation.ranAt, policy.evaluationWindowDays))}, then is suspended and conversations go to people. Whoever runs this server records a new one before then (npm run evaluate:assistance; see "Record an evaluation" on the Running Culpeo page of the docs).`}
            </p>
            {policy.aiSource === "admin" && (
              <p className="fx-hint">
                Visitor replies go out only from a model Foxden Admin lists as
                evaluated for Culpeo. Any other reply is withheld and the
                conversation goes to people.
              </p>
            )}
            <p className="fx-hint">
              The evaluation on record is the product&apos;s synthetic corpus;
              it does not test this inbox&apos;s knowledge or measure reply
              quality. Inbox-specific evaluation is not yet implemented.
            </p>
            <Checkbox
              checked={acknowledged}
              disabled={busy}
              onCheckedChange={setAcknowledged}
              label="I have reviewed the evaluation and accept that the agent will reply to visitors in this inbox without review."
            />
          </div>
        )}
        <p>
          {mode === "auto"
            ? "The agent replies only with cited, current external knowledge and hands the conversation to people when it cannot."
            : mode === "draft"
              ? "A person in this inbox can ask for a suggested reply or a summary: the conversation and this inbox's approved sources go to the model Foxden Admin chose. Every reply is reviewed and sent by a person. A new installation connected to Admin starts here."
              : "Every reply is reviewed and sent by a person."}{" "}
          Changing settings makes existing suggestions stale.
        </p>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <div className="ai-actions">
          <button type="button" className="fx-btn" onClick={close}>
            Cancel
          </button>
          <button
            className="fx-btn fx-btn-primary"
            disabled={
              busy ||
              (mode !== "off" && !!policy.aiBlocked) ||
              (mode === "auto" && (!policy.evaluation || !acknowledged))
            }
          >
            {busy ? "Saving…" : "Save AI settings"}
          </button>
        </div>
      </form>
      </DialogContent>
    </Dialog>
  );
}
