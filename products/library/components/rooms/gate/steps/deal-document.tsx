"use client";

import { useState } from "react";
import { Field, Input, Select } from "@/packages/brand/react/controls";
import { NOT_CONNECTED_NOTICE } from "@/lib/rooms/gate/words";
import styles from "../gate.module.css";
import { Wording, type StepFieldsProps } from "./common";

/**
 * Where the pipeline does not list the kind's signed step, the step follows the paper's own state, and
 * this says so before it is saved.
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
        <p className={styles.warning}>This room is not linked to a deal in Customers, so this step has no document to follow and keeps everyone out. Make the room from the deal's Rooms card in Customers.</p>
      ) : documents ? (
        documents.length ? (
          <>
            <Field label="Which of the deal's documents" hint={`The kinds of document the pipeline of ${deal && "title" in deal && deal.title ? deal.title : "the deal"} lists in Customers. It counts as signed however that was recorded there: the paper signed, or its signed step marked on the deal by hand.`}>
              <Select name="kind" value={kind} onChange={(e) => setKind(e.currentTarget.value)} required>
                {documents.map((d) => (
                  <option key={d.kind} value={d.kind}>{d.label}</option>
                ))}
              </Select>
            </Field>
            {chosen && !chosen.signedStepListed ? (
              <p className={styles.warning} role="note">
                This deal's pipeline has no {chosen.label} signed step ({chosen.signedStep}) in Customers, so the step follows the {chosen.label} paper's own state: a milestone marked by hand on the deal cannot open it. Add the step to the pipeline's milestones in Customers to count one.
              </p>
            ) : null}
          </>
        ) : (
          <p className={styles.warning}>This deal's pipeline lists no paper kinds in Customers yet. Add one there (Edit list beside its Agreements), then choose it here.</p>
        )
      ) : (
        <>
          {deal && "error" in deal ? <p className={styles.warning}>{deal.error} Type the document's kind as it is named in Customers, or come back once Customers answers.</p> : <p className={styles.warning}>{NOT_CONNECTED_NOTICE}</p>}
          <Field label="The document's kind in Customers (optional)" hint="Its key on the deal's pipeline, such as nda.">
            <Input name="kind" defaultValue={saved} maxLength={80} autoComplete="off" />
          </Field>
        </>
      )}
      <p className={styles.fact}>
        Only the paper's signatory is given the signing link, and only once a code has proved their address in this room: put "Verify an email address" before this step, or check addresses on every visit.
      </p>
      <Wording {...props} />
    </>
  );
}
