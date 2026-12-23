"use client";

import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { buttonClass, Select } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { ServiceMark } from "@/packages/brand/react/ServiceMark";
import { toast } from "@/packages/brand/react/Toaster";
import type { ServiceId } from "@/lib/social/services";

type Run = (prev: ActionState<{ url?: string }>, form: FormData) => Promise<ActionState<{ url?: string }>>;

/** Zernio and Outstand connect one network at a time, so they ask which first. */
export function ConnectAtService({ whose, service, serviceId, networks, connect, variant = "secondary", practice = false }: { whose: "company" | "own"; service: string; serviceId: ServiceId; networks: Array<{ network: string; label: string }> | null; connect: Run; variant?: "primary" | "secondary"; /** The practice service has no page: the button says so before a press, not after. */ practice?: boolean }) {
  const label = whose === "own" ? `Connect your own at ${service}` : `Connect more at ${service}`;
  if (practice)
    return (
      <span className="growth-svc-connect growth-actions">
        <button type="button" className={buttonClass({ variant })} disabled aria-describedby="growth-svc-practice">
          <ServiceMark service={serviceId} size={16} />
          {label}
        </button>
        <span id="growth-svc-practice" className="growth-muted growth-svc-note">
          The practice {service} has no page: its accounts are listed here.
        </span>
      </span>
    );
  return (
    <ActionForm
      action={connect}
      className="growth-svc-connect"
      onSuccess={(state) => {
        if (state.url) window.location.assign(state.url);
      }}
      onError={(state) => toast(state.error ?? "The service's page could not be opened. Try again.", { tone: "danger" })}
      renderMessage={(m) => (
        <span ref={m.ref as React.RefObject<HTMLSpanElement | null>} tabIndex={-1} role={m.tone === "error" ? "alert" : "status"} className="fx-controls-sr">
          {m.text}
        </span>
      )}
      footer={
        <SubmitButton className={buttonClass({ variant })} pendingLabel="Opening…">
          <ServiceMark service={serviceId} size={16} />
          {label}
        </SubmitButton>
      }
    >
      <input type="hidden" name="whose" value={whose} />
      {networks ? (
        <Field label="Network">
          <Select name="network" defaultValue={networks[0]?.network}>
            {networks.map((n) => (
              <option key={n.network} value={n.network}>
                {n.label}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
    </ActionForm>
  );
}
