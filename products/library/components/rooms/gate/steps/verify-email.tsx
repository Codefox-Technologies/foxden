"use client";

import { Field, Textarea } from "@/packages/brand/react/controls";
import { Wording, type StepFieldsProps } from "./common";

const lines = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === "string").join("\n") : "");

/**
 * Verify an email address (lib/rooms/gate/steps/verify-email.ts): with both lists empty, the address each
 * person was invited at; otherwise any address the lists cover. The room's blocked domains always win.
 */
export function VerifyEmailFields(props: StepFieldsProps) {
  const { config } = props;
  return (
    <>
      <Field label="Addresses (optional)" hint="One per line. Leave both lists empty to check the address each person was invited at.">
        <Textarea name="addresses" rows={2} defaultValue={lines(config?.addresses)} />
      </Field>
      <Field label="Domains (optional)" hint="One per line, such as apex.co.za: any address there, its subdomains too. The room's blocked domains always win.">
        <Textarea name="domains" rows={2} defaultValue={lines(config?.domains)} />
      </Field>
      <Wording {...props} />
    </>
  );
}
