"use client";

import { guard } from "@/lib/attempt";
import { ActionForm, SubmitButton } from "@/packages/brand/react/ActionForm";
import { Field, FormActions } from "@/packages/brand/react/Form";
import { PasswordInput } from "@/packages/brand/react/inputs";
import { importSealCertificateAction } from "./actions";
import { formMessage } from "./form-message";
import s from "./settings.module.css";

export default function ImportSealCertificateForm() {
  return (
    <ActionForm
      action={guard("Could not import the certificate", importSealCertificateAction)}
      className={s.fields}
      messageAt="end"
      renderMessage={formMessage}
      footer={
        <FormActions className={s.actions}>
          <SubmitButton className="fx-btn" pendingLabel="Importing…">
            Import and rotate
          </SubmitButton>
        </FormActions>
      }
    >
      <Field
        className={s.field}
        label="Certificate file (.p12 or .pfx)"
        hint="It must be allowed to sign documents. If it is not, the import is refused and says so."
        required
      >
        <input className="fx-file-native" name="p12" type="file" accept=".p12,.pfx,application/x-pkcs12" />
      </Field>
      <Field className={s.field} label="Passphrase" hint="Its private key is stored encrypted, like the generated one.">
        <PasswordInput name="passphrase" autoComplete="off" />
      </Field>
    </ActionForm>
  );
}
