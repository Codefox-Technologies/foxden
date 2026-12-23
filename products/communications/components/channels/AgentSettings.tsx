"use client";
import { useState } from "react";
import { formatDate } from "@codefox/shared/format";
import { ApiError, errorMessage, write } from "@/lib/client/api";
import type { AiPolicy } from "@/lib/client/types";
import { AI_BLOCKED_WORDS, autoNeedsEvaluationWords, evaluationLapsesOn } from "@/lib/ai/reasons";
import { Button, Card, FieldError, Select } from "@/packages/brand/react/controls";
import { Checkbox, Switch } from "@/packages/brand/react/Choice";
import { Field, Fieldset } from "@/packages/brand/react/Form";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { CardPending, StateChip, useSettings, type StateTone } from "./card";
import "../settings/settings.css";

// Whether the agent answers in this channel, and how it introduces itself: the one place it is set. The finer rules
// (small talk on or off, one clarifying question, answering after a handover, a closing line, replies per
// conversation) keep what the channel stores and have no field here.

type Draft = Pick<AiPolicy, "mode" | "agentName" | "handoffMessage" | "socialLine" | "stillWaitingLine" | "conversational"> & { autoDailyLimit: string };

const draftOf = (policy: AiPolicy): Draft => ({
  mode: policy.mode,
  agentName: policy.agentName,
  handoffMessage: policy.handoffMessage,
  socialLine: policy.socialLine,
  stillWaitingLine: policy.stillWaitingLine,
  conversational: policy.conversational,
  autoDailyLimit: String(policy.autoDailyLimit),
});

const MODE_WORDS: Record<AiPolicy["mode"], string> = {
  off: "Every reply is written and sent by a person.",
  draft: "A person can ask for a suggested reply or a summary. A person reviews and sends every reply.",
  auto: "The agent answers visitors from published knowledge, with its sources, and hands over to people when it cannot.",
};

function stateOf(policy: AiPolicy): { tone: StateTone; word: string } {
  if (policy.mode === "off") return { tone: "quiet", word: "Off" };
  if (policy.aiBlocked) return { tone: "warning", word: "Unavailable" };
  if (policy.mode === "draft") return { tone: "success", word: "Drafts replies" };
  return policy.autoStatus === "suspended" ? { tone: "warning", word: "Suspended" } : { tone: "success", word: "Answering" };
}

export function AgentSettings({ inboxId, userId, onChange }: { inboxId: string; userId: string; onChange: () => void }) {
  const { data, setData, error, reload } = useSettings<AiPolicy>(`/inboxes/${inboxId}/ai-policy`, userId);
  if (!data) return <CardPending title="Agent" error={error} reload={reload} />;
  return (
    <AgentForm
      key={data.revision}
      policy={data}
      userId={userId}
      saved={(next) => {
        setData(next);
        onChange();
      }}
    />
  );
}

function AgentForm({ policy, userId, saved }: { policy: AiPolicy; userId: string; saved: (policy: AiPolicy) => void }) {
  const [draft, setDraft] = useState(() => draftOf(policy));
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((current) => ({ ...current, [key]: value }));
  const auto = draft.mode === "auto";
  const state = stateOf(policy);

  async function save() {
    if (busy) return;
    setBusy(true);
    setError("");
    const { mode, autoDailyLimit, ...words } = draft;
    try {
      const next = await write<AiPolicy>(
        `/inboxes/${policy.inboxId}/ai-policy`,
        { mode, expectedRevision: policy.revision, ...(auto ? { ...words, autoDailyLimit: Number(autoDailyLimit), acknowledged } : {}) },
        "PATCH",
        { "X-Communications-User": userId },
      );
      toast("Agent settings saved.", { tone: "success" });
      saved(next);
    } catch (failure) {
      const said = failure instanceof ApiError && failure.code === "ai_policy_changed" ? "The agent's settings changed elsewhere. Refresh this page to load them." : errorMessage(failure);
      setError(said);
      toastError("Could not save the agent's settings", said);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card role="region" aria-label="Agent" title="Agent" subtitle="Who answers first when a visitor writes here." actions={<StateChip tone={state.tone}>{state.word}</StateChip>}>
      <form
        className="settings-body"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        {policy.aiBlocked && (
          <Alert tone="warning" size="sm">
            {AI_BLOCKED_WORDS[policy.aiBlocked]}{" "}
            {policy.adminUsageUrl && (
              <a href={policy.adminUsageUrl} target="_blank" rel="noreferrer">
                Open AI in Admin
              </a>
            )}
          </Alert>
        )}
        <fieldset className="fx-fieldset" disabled={busy}>
          <Field label="The agent" hint={MODE_WORDS[draft.mode]}>
            <Select value={draft.mode} onChange={(event) => set("mode", event.target.value as AiPolicy["mode"])}>
              <option value="off">Off</option>
              <option value="draft" disabled={!!policy.aiBlocked}>
                Drafts replies for people
              </option>
              <option value="auto" disabled={!!policy.aiBlocked}>
                Answers visitors
              </option>
            </Select>
          </Field>
        </fieldset>
        {auto && (
          <>
            <Fieldset legend="How it speaks" disabled={busy}>
              <Field label="Its name">
                <Input required maxLength={60} value={draft.agentName} onChange={(event) => set("agentName", event.target.value)} />
              </Field>
              <Switch
                checked={draft.conversational}
                onCheckedChange={(on) => set("conversational", on)}
                label="Talk between answers"
                description="Warm replies and follow-up questions in its own words. Facts still come only from published knowledge."
              />
              {policy.socialReply && (
                <Field label="Answer to a greeting" hint="{agent} becomes its name.">
                  <Textarea required maxLength={300} rows={2} value={draft.socialLine} onChange={(event) => set("socialLine", event.target.value)} />
                </Field>
              )}
              <Field label="When it hands over">
                <Textarea required maxLength={500} rows={3} value={draft.handoffMessage} onChange={(event) => set("handoffMessage", event.target.value)} />
              </Field>
              {policy.answerAfterHandoff && (
                <Field label="While a person is on the way">
                  <Textarea required maxLength={300} rows={2} value={draft.stillWaitingLine} onChange={(event) => set("stillWaitingLine", event.target.value)} />
                </Field>
              )}
              <Field label="Replies a day, at most" hint={policy.mode === "auto" ? `${policy.autoUsedToday} used today (UTC). Past the limit, people answer.` : "Past the limit, people answer until midnight UTC."}>
                <Input type="number" required min={1} max={200} value={draft.autoDailyLimit} onChange={(event) => set("autoDailyLimit", event.target.value)} />
              </Field>
            </Fieldset>
            {policy.evaluation ? (
              <>
                <p className="fx-hint">
                  {`Its test passed ${policy.evaluation.passed} of ${policy.evaluation.cases} on ${formatDate(policy.evaluation.ranAt)}, and counts until ${formatDate(evaluationLapsesOn(policy.evaluation.ranAt, policy.evaluationWindowDays))}. The test uses made-up questions, not this channel's knowledge.`}
                </p>
                <Checkbox checked={acknowledged} disabled={busy} onCheckedChange={setAcknowledged} label="The agent may reply to visitors here without a person reading it first." />
              </>
            ) : (
              <Alert tone="warning" size="sm">
                {autoNeedsEvaluationWords(policy.evaluationWindowDays)}
              </Alert>
            )}
          </>
        )}
        <FieldError>{error}</FieldError>
        <div className="fx-page-actions">
          <Button variant="primary" loading={busy} loadingLabel="Saving…" disabled={(draft.mode !== "off" && !!policy.aiBlocked) || (auto && (!policy.evaluation || !acknowledged))}>
            Save agent
          </Button>
        </div>
      </form>
    </Card>
  );
}
