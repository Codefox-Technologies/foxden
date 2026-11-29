"use client";

import { ActionForm } from "@/packages/brand/react/ActionForm";
import { toastNotice, toastRefusal } from "@/components/settings/saved";
import { sendTestMailAction } from "@/components/shares/actions";

/** Settings, Email: a test message to the manager asking. */
export function TestMailForm() {
  return (
    <ActionForm action={sendTestMailAction} onError={toastRefusal("The test message was not sent.")} onSuccess={toastNotice} renderMessage={() => null}>
      <button type="submit" className="fx-btn">Send me a test message</button>
    </ActionForm>
  );
}
