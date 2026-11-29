"use client";

import { Field, Input, Select } from "@/packages/brand/react/controls";
import { ACCEPTANCE_NOTICE, DEFAULT_STATEMENT } from "@/lib/rooms/gate/words";
import styles from "../gate.module.css";
import { Choice, Wording, type StepFieldsProps } from "./common";

const str = (v: unknown) => (typeof v === "string" ? v : "");

/**
 * Accept terms (lib/rooms/gate/steps/accept-terms.ts): a doc from the room's sources pinned to a version,
 * the words the visitor ticks, and whether a newer version you publish asks everyone again. The owner is
 * told here that an acceptance is a record, not a signature.
 */
export function AcceptTermsFields(props: StepFieldsProps) {
  const { config, docs } = props;
  const spaces = [...new Set(docs.map((d) => d.space))];
  return (
    <>
      <p className={styles.notice}>{ACCEPTANCE_NOTICE}</p>
      <Field label="The terms" hint="A doc from this room's space, or a space that lets rooms show its pages. Write the terms there, then choose it.">
        <Select name="pageId" required defaultValue={str(config?.pageId)} search={docs.length > 8}>
          <option value="">Choose a doc</option>
          {spaces.map((s) => (
            <optgroup key={s} label={s}>
              {docs.filter((d) => d.space === s).map((d) => (
                <option key={d.id} value={d.id}>{d.title}</option>
              ))}
            </optgroup>
          ))}
        </Select>
      </Field>
      <Field label="Version (optional)" hint="Blank: the latest saved version. It stays as it is until you publish a newer one.">
        <Input name="version" type="number" inputMode="numeric" min={1} defaultValue={typeof config?.version === "number" ? String(config.version) : ""} />
      </Field>
      <Field label="What they agree to" hint={`The words beside the box they tick. Blank: "${DEFAULT_STATEMENT}"`}>
        <Input name="statement" maxLength={400} placeholder={DEFAULT_STATEMENT} defaultValue={config?.statement === DEFAULT_STATEMENT ? "" : str(config?.statement)} autoComplete="off" />
      </Field>
      <Choice name="askAgain" label="Ask again when I publish a newer version" hint="Off: one acceptance stands, whatever you publish later." defaultChecked={config ? config.askAgain === true : true} />
      <Wording {...props} />
    </>
  );
}
