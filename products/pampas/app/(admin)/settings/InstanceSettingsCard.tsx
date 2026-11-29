"use client";

import type { ActionState } from "@codefox/shared/http/action";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { SettingsGroup } from "@/packages/brand/react/Frame";
import { Input } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";
import { errorMessage, toast, toastError } from "@/packages/brand/react/Toaster";
import { isRedirect } from "@/packages/brand/react/toast-store";

export function InstanceSettingsCard({
  orgName: initialOrgName,
  companyName,
  companyNameSetInAdmin,
  operatorContact: initialOperatorContact,
  companyContact,
  save,
}: {
  /** The operator name saved here, or empty when the disclosure uses the company's name. */
  orgName: string;
  /** The company's name, used while the field is empty: Codefox Admin's when connected, else the instance's. */
  companyName: string;
  companyNameSetInAdmin: boolean;
  operatorContact: string;
  /** The company's support address from Codefox Admin, used while the contact is empty; null when it has none or Pampas runs alone. */
  companyContact: string | null;
  save: (input: { orgName: string; operatorContact: string }) => Promise<ActionState>;
}) {
  const [orgName, setOrgName] = useState(initialOrgName);
  const [operatorContact, setOperatorContact] = useState(initialOperatorContact);
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  function submit() {
    setError(undefined);
    startTransition(async () => {
      try {
        const result = await save({ orgName, operatorContact });
        if (result.error) {
          setError(result.error);
          return;
        }
        setOrgName(orgName.trim());
        setOperatorContact(operatorContact.trim());
        toast("Operator details saved", { tone: "success" });
        router.refresh();
      } catch (err) {
        if (isRedirect(err)) throw err;
        setError(errorMessage(err));
        toastError("Could not save the operator details", err);
      }
    });
  }

  return (
    <SettingsGroup
      title="Operator details"
      description="These details identify the operator in every generated respondent disclosure."
    >
      <form
        className="grid justify-items-start gap-4 px-4 py-3"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Field
          className="w-full max-w-md"
          label="Operator name"
          hint={
            companyNameSetInAdmin
              ? "Leave empty to use the company name set in Foxden Admin. Fill it in only when the disclosure must name the operator differently, by a legal name for instance."
              : "Leave empty to use the configured instance name."
          }
        >
          <Input
            value={orgName}
            maxLength={200}
            placeholder={companyName}
            onValueChange={(next) => {
              setOrgName(next);
              setError(undefined);
            }}
          />
        </Field>
        <Field
          className="w-full max-w-md"
          label="Operator contact"
          hint={
            companyNameSetInAdmin
              ? "An email address, phone number, or contact URL. Leave empty to use the support address set in Foxden Admin. With none set there either, the disclosure directs respondents to contact the operator of the site."
              : "An email address, phone number, or contact URL. When empty, the disclosure directs respondents to contact the operator of the site."
          }
        >
          <Input
            value={operatorContact}
            maxLength={500}
            spellCheck={false}
            placeholder={companyContact ?? "privacy@example.com"}
            onValueChange={(next) => {
              setOperatorContact(next);
              setError(undefined);
            }}
          />
        </Field>
        {error ? <Alert tone="danger" size="sm" live="assertive">{error}</Alert> : null}
        <Button type="submit" loading={pending} loadingLabel="Saving…">Save operator details</Button>
      </form>
    </SettingsGroup>
  );
}
