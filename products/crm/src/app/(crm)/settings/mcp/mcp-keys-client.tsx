"use client";

import { useActionState } from "@/components/toasts";
import { KeyRound } from "lucide-react";
import { Badge, Field, Input, Table, Td, Th, formatDate } from "@/components/ui";
import { ModalFooter } from "@/components/modal";
import type { McpApiKeyRow } from "@/modules/mcp-keys/service";
import { SecretReveal } from "@brand/react/copy";
import { RowActions } from "@brand/react/RowActions";
import { createMcpKeyAction, revokeMcpKeyAction, type McpKeyState } from "../actions";

/**
 * The New key dialog's form. It stays open once the key is minted, to show it
 * the one time it can be shown.
 */
export function NewMcpKey() {
  const [state, action, pending] = useActionState<McpKeyState, FormData>(createMcpKeyAction, {});

  return (
    <form action={action} className="space-y-4">
      <Field label="Key label">
        <Input name="label" placeholder="Browser extension" maxLength={60} />
      </Field>
      {state.token ? <NewKeyBanner token={state.token} /> : null}
      <ModalFooter label="Generate key" pendingLabel="Generating…" pending={pending} error={state.error} />
    </form>
  );
}

/** Your keys, a row each: its label and prefix, when it was made and last used, and its state. */
export function McpKeysTable({ keys }: { keys: McpApiKeyRow[] }) {
  if (keys.length === 0) {
    return (
      <p className="px-5 py-4 text-sm text-muted-foreground">
        No API keys yet. Make one with New key to connect the Fennec browser extension.
      </p>
    );
  }
  return (
    <Table className="fx-table-stack table-fixed">
      <thead>
        <tr>
          <Th>Key</Th>
          <Th className="fx-col-secondary w-[16%]">Created</Th>
          <Th className="w-[16%]">Last used</Th>
          <Th className="w-[14%]">Status</Th>
          <Th className="w-16">
            <span className="sr-only">Actions</span>
          </Th>
        </tr>
      </thead>
      <tbody>
        {keys.map((key) => {
          const revoked = key.revokedAt !== null;
          return (
            <tr key={key.id}>
              <Td className="fx-cell-primary">
                <span className="flex min-w-0 items-center gap-3">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-[var(--fx-accent-soft)] text-[var(--fx-accent-ink)]">
                    <KeyRound className="size-4" aria-hidden />
                  </span>
                  <span className="min-w-0">
                    <span className={revoked ? "block font-medium text-muted-foreground sm:truncate" : "block font-medium text-foreground sm:truncate"}>{key.label}</span>
                    <code className="fx-cell-sub font-mono">{key.prefix}…</code>
                  </span>
                </span>
              </Td>
              <Td className="fx-col-secondary text-xs text-muted-foreground tabular-nums">{formatDate(key.createdAt)}</Td>
              <Td data-label="Last used" className="text-xs text-muted-foreground tabular-nums">
                {key.lastUsedAt ? formatDate(key.lastUsedAt) : "Never"}
              </Td>
              <Td>
                {revoked ? (
                  <Badge tone="serious" className="fx-chip-dot">Revoked</Badge>
                ) : (
                  <Badge tone="good" className="fx-chip-dot">Active</Badge>
                )}
              </Td>
              <Td className="fx-cell-end text-right">
                <RowActions
                  label={`Actions for ${key.label}`}
                  actions={[
                    {
                      label: "Revoke",
                      tone: "danger",
                      hidden: revoked,
                      run: revokeMcpKeyAction.bind(null, key.id),
                      confirm: {
                        title: `Revoke “${key.label}”?`,
                        message: "Anything using this key stops working at once. This cannot be undone.",
                        confirmLabel: "Revoke",
                      },
                    },
                  ]}
                />
              </Td>
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}

/** One-time reveal of a freshly minted key — the raw token is never recoverable. */
function NewKeyBanner({ token }: { token: string }) {
  return (
    <SecretReveal
      secret={token}
      note="This key disappears once the dialog closes. Paste the key where it is needed."
    />
  );
}
