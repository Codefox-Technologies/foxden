"use client";

import { useState } from "react";
import { Field, Input, Select } from "@/packages/brand/react/controls";
import { NOT_CONNECTED_NOTICE } from "@/lib/rooms/gate/words";
import styles from "../gate.module.css";
import { Wording, type StepFieldsProps } from "./common";

/**
 * The deal's own document, from Fennec (lib/rooms/gate/steps/deal-document.ts): which of the deal's
 * documents it follows, from the kinds its pipeline lists in Fennec. Where the pipeline does not list the
 * kind's signed step, the step follows the paper's own state, and this says so before it is saved.
 */
export function DealDocumentFields(props: StepFieldsProps) {
  const { config, dealLinked, deal } = props;
  const saved = typeof config?.kind === "string" ? config.kind : "";
  const documents = deal && "documents" in deal ? deal.documents : null;
  const [kind, setKind] = useState(saved || documents?.[0]?.kind || "");
  const chosen = documents?.find((d) => d.kind === kind) ?? null;
  return (
    <>
      {!dealLinked ? (
        <p className={styles.warning}>This room is not linked to a Fennec deal, so this step has no document to follow and keeps everyone out. Make the room from the deal's Rooms card in Fennec.</p>
      ) : documents ? (
        documents.length ? (
          <>
            <Field label="Which of the deal's documents" hint={`The kinds of document the pipeline of ${deal && "title" in deal && deal.title ? deal.title : "the deal"} lists in Fennec. It counts as signed however Fennec recorded it: the paper signed, or its signed step marked on the deal by hand.`}>
              <Select name="kind" value={kind} onChange={(e) => setKind(e.currentTarget.value)} required>
                {documents.map((d) => (
                  <option key={d.kind} value={d.kind}>{d.label}</option>
                ))}
              </Select>
            </Field>
            {chosen && !chosen.signedStepListed ? (
              <p className={styles.warning} role="note">
                This deal's pipeline has no {chosen.label} signed step ({chosen.signedStep}) in Fennec, so the step follows the {chosen.label} paper's own state: a milestone marked by hand on the deal cannot open it. Add the step to the pipeline's milestones in Fennec to count one.
              </p>
            ) : null}
          </>
        ) : (
          <p className={styles.warning}>This deal's pipeline lists no paper kinds in Fennec yet. Add one there (Edit list beside its Agreements), then choose it here.</p>
        )
      ) : (
        <>
          {deal && "error" in deal ? <p className={styles.warning}>{deal.error} Type the document's kind as Fennec names it, or come back once Fennec answers.</p> : <p className={styles.warning}>{NOT_CONNECTED_NOTICE}</p>}
          <Field label="The document's kind in Fennec (optional)" hint="Its key on the deal's pipeline, such as nda.">
            <Input name="kind" defaultValue={saved} maxLength={80} autoComplete="off" />
          </Field>
        </>
      )}
      <p className={styles.fact}>
        Fennec hands the signing link only to the paper's signatory, and only once a code has proved their address in this room: put "Verify an email address" before this step, or check addresses on every visit.
      </p>
      <Wording {...props} />
    </>
  );
}
