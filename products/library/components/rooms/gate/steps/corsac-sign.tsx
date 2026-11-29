"use client";

import { useEffect, useState, useTransition } from "react";
import { Field, Input, Select } from "@/packages/brand/react/controls";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { errorMessage, toast, toastError } from "@/packages/brand/react/toast-store";
import { caught } from "../../failed";
import { corsacTemplateAction, corsacTemplatesAction, sendNewDocumentAction } from "@/app/(app)/rooms/[id]/gate/corsac-actions";
import type { StepCard } from "@/lib/rooms/gate/screens";
import type { TemplateDetail, TemplateSummary } from "@/lib/integrations/corsac/templates";
import { FIELD_SOURCE_WORDS, FIELD_SOURCES, type FieldSource } from "@/lib/integrations/corsac/words";
import { NOT_CONNECTED_NOTICE } from "@/lib/rooms/gate/words";
import styles from "../gate.module.css";
import { Wording, type StepFieldsProps } from "./common";

/** The settings a saved step had, as the form edits them. */
interface Draft {
  templateId: string;
  signatoryRole: string;
  signatoryId: string;
  others: Record<string, { name: string; email: string }>;
  fields: Record<string, { from: FieldSource | ""; text: string }>;
  delegate: boolean;
  nominate: boolean;
}

type Saved = {
  templateId?: string;
  signatoryRole?: string;
  signatoryId?: string | null;
  others?: Array<{ roleName: string; name: string; email: string }>;
  fields?: Array<{ fieldId: string; from: FieldSource; text?: string }>;
  delegate?: boolean;
  nominate?: boolean;
};

function fromConfig(config: StepFieldsProps["config"], firstInvitee: string): Draft {
  const d = (config?.document ?? {}) as Saved;
  return {
    templateId: d.templateId ?? "",
    signatoryRole: d.signatoryRole ?? "",
    signatoryId: d.signatoryId ?? firstInvitee,
    others: Object.fromEntries((d.others ?? []).map((o) => [o.roleName, { name: o.name, email: o.email }])),
    fields: Object.fromEntries((d.fields ?? []).map((f) => [f.fieldId, { from: f.from, text: f.text ?? "" }])),
    delegate: d.delegate ?? true,
    nominate: d.nominate ?? false,
  };
}

/**
 * Sign a document in Corsac (lib/rooms/gate/steps/corsac-sign.ts): the template, from those the
 * organisation shares in Corsac (read from Corsac when the form opens), the role the signatory signs as
 * and who that is, a person for each of the template's other roles, what fills each text field, and the
 * two owner options. Sent as one JSON field, checked again against Corsac when it is saved.
 */
export function CorsacSignFields(props: StepFieldsProps) {
  const { config, invitees } = props;
  const [draft, setDraft] = useState<Draft>(() => fromConfig(config, invitees[0]?.id ?? ""));
  const [templates, setTemplates] = useState<TemplateSummary[] | null>(null);
  const [detail, setDetail] = useState<TemplateDetail | null>(null);
  const [problem, setProblem] = useState<{ text: string; notConnected: boolean } | null>(null);

  useEffect(() => {
    let live = true;
    corsacTemplatesAction().then(
      (a) => {
        if (!live) return;
        if (a.ok) setTemplates(a.value);
        else setProblem({ text: a.error, notConnected: !!a.notConnected });
        // Not connected is how this Vulpes is set up, said in place; anything else is a failure.
        if (!a.ok && !a.notConnected) toastError("Corsac's templates could not be read", new Error(a.error));
      },
      (error: unknown) => {
        if (!live) return;
        setProblem({ text: errorMessage(error), notConnected: false });
        toastError("Corsac's templates could not be read", error);
      },
    );
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!draft.templateId) return setDetail(null);
    let live = true;
    corsacTemplateAction(draft.templateId).then((a) => {
      if (!live) return;
      if (!a.ok) {
        if (!a.notConnected) toastError("The template could not be read", new Error(a.error));
        return setProblem({ text: a.error, notConnected: !!a.notConnected });
      }
      setProblem(null);
      setDetail(a.value);
      setDraft((d) => (a.value.roles.some((r) => r.roleName === d.signatoryRole && r.role === "signer") ? d : { ...d, signatoryRole: a.value.roles.find((r) => r.role === "signer")?.roleName ?? "" }));
    }, (error: unknown) => {
      if (!live) return;
      setProblem({ text: errorMessage(error), notConnected: false });
      toastError("The template could not be read", error);
    });
    return () => {
      live = false;
    };
  }, [draft.templateId]);

  if (problem?.notConnected)
    return (
      <>
        <p className={styles.warning}>{NOT_CONNECTED_NOTICE} Connect Corsac to Vulpes to choose its template and signatory: in Foxden Admin, open Server, Products and choose Connect the products.</p>
        <Wording {...props} />
      </>
    );

  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const ready = detail && detail.id === draft.templateId ? detail : null;
  const others = ready ? ready.roles.filter((r) => r.roleName !== draft.signatoryRole) : [];
  const sent = {
    templateId: draft.templateId,
    signatoryRole: draft.signatoryRole,
    signatoryId: draft.signatoryId || null,
    others: others.map((r) => ({ roleName: r.roleName, name: draft.others[r.roleName]?.name ?? "", email: draft.others[r.roleName]?.email ?? "" })),
    fields: (ready?.fields ?? []).flatMap((f) => {
      const m = draft.fields[f.id];
      return m?.from ? [{ fieldId: f.id, from: m.from, ...(m.from === "text" ? { text: m.text } : {}) }] : [];
    }),
    delegate: draft.delegate,
    nominate: draft.nominate,
  };

  return (
    <>
      {problem && <p className={styles.warning} role="alert">{problem.text}</p>}
      <input type="hidden" name="document" value={draft.templateId ? JSON.stringify(sent) : ""} />
      <Field label="Template" hint="Any template your organisation shares with everyone in Corsac. One that is not shared there is not listed.">
        <Select value={draft.templateId} onChange={(e) => set({ templateId: e.currentTarget.value, fields: {} })} search={(templates?.length ?? 0) > 8} disabled={!templates}>
          <option value="">{templates ? (templates.length ? "Choose a template" : "No template is shared with the organisation") : "Reading Corsac's templates..."}</option>
          {(templates ?? []).map((t) => (
            <option key={t.id} value={t.id}>{t.title}{t.testMode ? " (test)" : ""}</option>
          ))}
        </Select>
      </Field>
      {ready && (
        <>
          <Field label="The signatory signs as" hint="The template's role the person who signs fills.">
            <Select value={draft.signatoryRole} onChange={(e) => set({ signatoryRole: e.currentTarget.value })}>
              {ready.roles.filter((r) => r.role === "signer").map((r) => (
                <option key={r.roleName} value={r.roleName}>{r.roleName}</option>
              ))}
            </Select>
          </Field>
          <Field label="Who signs for everyone" hint={invitees.length ? "When the step opens the room for everyone: once this invitee signs, everyone is let in. When each person signs their own, this is not used." : "Invite the person who signs to the room first, then choose them here. When each person signs their own, nobody is named."}>
            <Select value={draft.signatoryId} onChange={(e) => set({ signatoryId: e.currentTarget.value })} search={invitees.length > 8}>
              <option value="">Nobody named</option>
              {invitees.map((i) => (
                <option key={i.id} value={i.id}>{i.name} ({i.email})</option>
              ))}
            </Select>
          </Field>
          {others.map((r) => (
            <div key={r.roleName} className={styles.opensFor}>
              <span className="fx-label">{r.roleName}</span>
              <Field label={`${r.roleName}: name`}>
                <Input value={draft.others[r.roleName]?.name ?? ""} onChange={(e) => set({ others: { ...draft.others, [r.roleName]: { name: e.currentTarget.value, email: draft.others[r.roleName]?.email ?? "" } } })} autoComplete="off" />
              </Field>
              <Field label={`${r.roleName}: email`} hint={r.role === "signer" ? "They sign too, in Corsac." : `They are sent it as Corsac's ${r.role}.`}>
                <Input type="email" value={draft.others[r.roleName]?.email ?? ""} onChange={(e) => set({ others: { ...draft.others, [r.roleName]: { name: draft.others[r.roleName]?.name ?? "", email: e.currentTarget.value } } })} autoComplete="off" />
              </Field>
            </div>
          ))}
          {ready.fields.length > 0 && <p className={styles.fact}>What fills the template&apos;s text fields. What the room fills, the signer cannot change; a field left empty is theirs to fill.</p>}
          {ready.fields.map((f) => {
            const label = f.label || `A text field on page ${f.page}`;
            const m = draft.fields[f.id] ?? { from: "", text: "" };
            return (
              <div key={f.id} className={styles.opensFor}>
                <Field label={`Fills "${label}"`} hint={f.roleName ? `${f.roleName}'s field.` : undefined}>
                  <Select value={m.from} onChange={(e) => set({ fields: { ...draft.fields, [f.id]: { ...m, from: e.currentTarget.value as FieldSource | "" } } })}>
                    <option value="">Nothing: left for the signer</option>
                    {FIELD_SOURCES.map((s) => (
                      <option key={s} value={s}>{FIELD_SOURCE_WORDS[s]}</option>
                    ))}
                  </Select>
                </Field>
                {m.from === "text" && (
                  <Field label={`Text for "${label}"`}>
                    <Input value={m.text} maxLength={500} onChange={(e) => set({ fields: { ...draft.fields, [f.id]: { ...m, text: e.currentTarget.value } } })} autoComplete="off" />
                  </Field>
                )}
              </div>
            );
          })}
          <label className={styles.choice}>
            <input type="checkbox" checked={draft.delegate} onChange={(e) => set({ delegate: e.currentTarget.checked })} />
            <span className={styles.choiceText}>
              <span className={styles.choiceLabel}>The signatory may pass it to someone else in Corsac</span>
              <span className="fx-hint">Corsac&apos;s own delegation: before they start, they can hand their part to a colleague there.</span>
            </span>
          </label>
          <label className={styles.choice}>
            <input type="checkbox" checked={draft.nominate} onChange={(e) => set({ nominate: e.currentTarget.checked })} />
            <span className={styles.choiceText}>
              <span className={styles.choiceLabel}>Another invitee may name someone else to sign</span>
              <span className="fx-hint">For everyone&apos;s document: the document is voided and sent to the person they name instead. You are told when they do.</span>
            </span>
          </label>
        </>
      )}
      <Wording {...props} />
    </>
  );
}

/** The step's "send a new document", for one that will not be signed. */
export function SendNewDocument({ roomId, step }: { roomId: string; step: Pick<StepCard, "id" | "title" | "opensFor"> }) {
  const [pending, start] = useTransition();
  const confirm = useConfirm();
  return (
    <button
      type="button"
      className="fx-btn fx-btn-sm"
      disabled={pending}
      onClick={async () => {
        if (!(await confirm({ title: "Send a new document?", message: step.opensFor === "everyone" ? "Corsac sends a new document to the signatory to sign. The old one stays voided, declined or expired there." : "Corsac sends a new document to each person whose document will not be signed now.", confirmLabel: "Send it" }))) return;
        start(async () => {
          const done = await caught("That did not work", sendNewDocumentAction(roomId, step.id));
          if (!done) return;
          if (done.error) toastError("That did not work", new Error(done.error));
          else if (done.notice) toast(done.notice, { tone: "success" });
        });
      }}
    >
      Send a new document
    </button>
  );
}

