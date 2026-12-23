import NextLink from "next/link";
import { buttonClass } from "@/packages/brand/react/controls";
import { AppAction } from "@/packages/brand/react/OtherApp";
import { Icon } from "@/packages/brand/react/icons";
import type { FormRow } from "@/lib/forms/forms";
import { isPracticePampasKey } from "@/lib/forms/pampas-link";
import { FORM_RECORD_COPY } from "@/lib/forms/words";
import { ArchiveFormButton } from "./ArchiveFormButton";
import { PageHead } from "@/components/shell/PageHead";
import { StateMark } from "@/components/moments/StateMark";
import { formStateMark } from "@/components/pages/states";

export function FormHead({
  form,
  link,
  archive,
}: {
  form: Pick<FormRow, "id" | "name" | "archivedAt" | "confirm" | "switchedOffAt" | "askedAt" | "pampasForm">;
  link: string;
  /** Null hides the button. */
  archive: (() => Promise<{ error?: string }>) | null;
}) {
  // A practice Pampas's form opens nowhere, so it has no builder to lead to.
  const edit = form.archivedAt || isPracticePampasKey(form.pampasForm?.key) ? null : (form.pampasForm?.editAddress ?? null);
  return (
    <PageHead composition="record"
      eyebrow={
        <span className="growth-trail">
          <NextLink href="/forms">Forms</NextLink>
        </span>
      }
      title={form.name}
      // A form shown by Pampas confirms every address by email, whatever its own column says.
      state={<StateMark {...formStateMark({ ...form, confirm: true }, true)} />}
      actions={
        <>
          {edit ? (
            <AppAction app="pampas" href={edit}>
              {FORM_RECORD_COPY.edit}
            </AppAction>
          ) : null}
          <a className={buttonClass({ variant: "secondary" })} href={link} target="_blank" rel="noreferrer">
            <Icon name="external-link" /> Open the form
          </a>
          {archive && !form.archivedAt ? <ArchiveFormButton name={form.name} archive={archive} /> : null}
        </>
      }
    />
  );
}
