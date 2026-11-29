"use client";

import { useState, useTransition } from "react";
import { Button, Chip, Select } from "@/packages/brand/react/controls";
import { SecretReveal } from "@/packages/brand/react/copy";
import { Field } from "@/packages/brand/react/Form";
import { SettingsGroup } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";
import { RowActions } from "@/packages/brand/react/RowActions";
import { errorMessage, toast, toastError } from "@/packages/brand/react/Toaster";
import { isRedirect } from "@/packages/brand/react/toast-store";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";

export interface ApiKeyView {
  id: string;
  label: string;
  scope: string;
  /** ISO instants, drawn in the reader's own zone as every other time in the app is. The digest is never sent down. */
  createdAt: string;
  lastUsedAt: string | null;
  revoked: boolean;
}

const SCOPE_WORDS: Record<string, string> = { read: "can only fetch", readwrite: "can fetch, create and change" };

export function ApiKeysCard({
  keys,
  create,
  revoke,
}: {
  keys: ApiKeyView[];
  create: (formData: FormData) => Promise<{ secret: string } | { error: string }>;
  revoke: (id: string) => Promise<{ ok: true } | { error: string }>;
}) {
  const [label, setLabel] = useState("");
  const [scope, setScope] = useState("read");
  const [secret, setSecret] = useState<string>();
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const active = keys.filter((key) => !key.revoked).length;

  function mint() {
    setError(undefined);
    startTransition(async () => {
      try {
        const formData = new FormData();
        formData.set("label", label);
        formData.set("scope", scope);
        const result = await create(formData);
        if ("error" in result) {
          setError(result.error);
          return;
        }
        setLabel("");
        setScope("read");
        setSecret(result.secret);
        toast("API key created", { tone: "success", description: "Copy it now. It is shown only once." });
      } catch (err) {
        if (isRedirect(err)) throw err;
        setError(errorMessage(err));
        toastError("Could not create the key", err);
      }
    });
  }

  return (
    <SettingsGroup
      title="API keys"
      description={<>
        Bearer keys for the REST API, {active === 1 ? "1 in use" : `${active} in use`}. A read only key
        can only fetch; a read and write key can also create and change.
      </>}
    >
      {secret ? (
        <div className="grid justify-items-start gap-2 px-4 py-3">
          <SecretReveal secret={secret} note="This is the new key." />
          <Button type="button" variant="ghost" onClick={() => setSecret(undefined)}>Done</Button>
        </div>
      ) : null}

      <form
        className="grid gap-3 px-4 py-3"
        onSubmit={(event) => {
          event.preventDefault();
          mint();
        }}
      >
        <div className="flex flex-wrap items-end gap-3">
          <Field className="min-w-48 flex-1" label="Label">
            <Input
              autoComplete="off"
              maxLength={64}
              placeholder="e.g. reporting script"
              value={label}
              onValueChange={(next) => {
                setLabel(next);
                setError(undefined);
              }}
            />
          </Field>
          <Field className="w-40" label="Scope">
            <Select value={scope} onChange={(event) => setScope(event.target.value)}>
              <option value="read">Read only</option>
              <option value="readwrite">Read and write</option>
            </Select>
          </Field>
          <Button type="submit" disabled={pending}>Create key</Button>
        </div>
        {error ? <Alert tone="danger" size="sm" live="assertive">{error}</Alert> : null}
      </form>

      <Table caption="API keys" stack>
        <THead>
          <Tr>
            <Th>Label</Th>
            <Th>Scope</Th>
            <Th>Created</Th>
            <Th>Last used</Th>
            <Th width={96}><span className="fx-sr-only">State and actions</span></Th>
          </Tr>
        </THead>
        <TBody>
          {keys.length === 0 ? <TableEmpty columns={5} bare headingLevel={3} title="No API keys yet" hint="Create one above for a script or an integration." /> : keys.map((key) => (
            <Tr key={key.id}>
              <Td><strong>{key.label}</strong></Td>
              <Td>{key.scope === "readwrite" ? "Read and write" : "Read only"}</Td>
              <Td><LocalTime at={key.createdAt} format="datetime" /></Td>
              <Td>{key.lastUsedAt ? <LocalTime at={key.lastUsedAt} format="relative" /> : "Never"}</Td>
              <Td align="end">
                {key.revoked ? (
                  <Chip tone="quiet" icon={<Icon name="ban" size={14} />}>Revoked</Chip>
                ) : (
                  <RowActions
                    label={`Actions for ${key.label}`}
                    actions={[
                      {
                        label: "Revoke",
                        tone: "danger",
                        run: () => revoke(key.id),
                        confirm: {
                          title: `Revoke “${key.label}”?`,
                          message: `Every request made with the “${key.label}” key, which ${SCOPE_WORDS[key.scope] ?? key.scope}, stops working immediately. A revoked key cannot be restored; make a new one instead.`,
                          confirmLabel: "Revoke key",
                        },
                        done: "API key revoked",
                      },
                    ]}
                  />
                )}
              </Td>
            </Tr>
          ))}
        </TBody>
      </Table>
    </SettingsGroup>
  );
}
