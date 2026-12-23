"use client";

import { ApiKeyForm, type SecretState } from "@/packages/brand/react/ApiKeyForm";
import { ApiKeysPanel } from "@/packages/brand/react/ApiKeysPanel";
import { SettingsGroup } from "@/packages/brand/react/Frame";

interface ApiKeyView {
  id: string;
  label: string;
  scope: string;
  /** ISO instants, drawn in the reader's own zone as every other time in the app is. The digest is never sent down. */
  createdAt: string;
  lastUsedAt: string | null;
  revoked: boolean;
}

const SCOPE_WORDS: Record<string, string> = { read: "can only fetch", readwrite: "can fetch, create and change" };

/** The API keys settings card, on the library's key form and keys table. */
export function ApiKeysCard({
  keys,
  create,
  revoke,
}: {
  keys: ApiKeyView[];
  create: (formData: FormData) => Promise<{ secret: string } | { error: string }>;
  revoke: (id: string) => Promise<{ ok: true } | { error: string }>;
}) {
  const active = keys.filter((key) => !key.revoked).length;
  const scopeOf = new Map(keys.map((key) => [key.id, key.scope]));
  // The library's form takes the suite's ActionState; Pampas's action answers the secret or the refusal.
  const mint = async (_prev: SecretState, formData: FormData): Promise<SecretState> => {
    const result = await create(formData);
    return "error" in result ? { error: result.error } : { ok: true, secret: result.secret };
  };

  return (
    <SettingsGroup
      title="API keys"
      description={<>
        Bearer keys for the REST API, {active === 1 ? "1 in use" : `${active} in use`}. A read only key
        can only fetch; a read and write key can also create and change.
      </>}
    >
      <div className="px-4 py-3">
        <ApiKeyForm
          action={mint}
          labelPlaceholder="e.g. reporting script"
          labelMaxLength={64}
          scopes={[
            { value: "read", label: "Read only" },
            { value: "readwrite", label: "Read and write" },
          ]}
          words={{ created: "This is the new key." }}
        />
      </div>

      <ApiKeysPanel
        caption="API keys"
        scopes
        headingLevel={3}
        revoke={revoke}
        empty={{ title: "No API keys yet", hint: "Create one above for a script or an integration." }}
        words={{ key: "Label", actions: "State and actions" }}
        revokeConfirm={(key) => {
          const scope = scopeOf.get(key.id) ?? "";
          return {
            title: `Revoke “${key.label}”?`,
            message: `Every request made with the “${key.label}” key, which ${SCOPE_WORDS[scope] ?? scope}, stops working immediately. A revoked key cannot be restored; make a new one instead.`,
            confirmLabel: "Revoke key",
          };
        }}
        revokedNotice={() => "API key revoked"}
        keys={keys.map((key) => ({
          id: key.id,
          label: key.label,
          scope: key.scope === "readwrite" ? "Read and write" : "Read only",
          createdAt: key.createdAt,
          lastUsedAt: key.lastUsedAt,
          revoked: key.revoked,
        }))}
      />
    </SettingsGroup>
  );
}
