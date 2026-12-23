import { FormGrid } from "@brand/react/FormLayout";
import { Alert } from "@brand/react/Notice";

import { IdentCell, THead, TBody, Tr } from "@brand/react/Table";
import { ActionForm } from "@/components/action-form";
import { ConsoleRowActions } from "@/components/row-actions";
import { Badge, Field, Input, Select, TableWrap, Td, Th, When } from "@/components/ui";
import { StickyDisclosure } from "@/components/sticky-disclosure";
import { PASTEABLE_PROVIDERS, keyServices, type PasteableProviderId, type ProviderKeyRow } from "@/modules/llm/keys";
import { PROVIDERS } from "@/modules/llm/providers";
import { removeLlmProviderKeyAction, saveLlmProviderKeyAction } from "../actions";

/** A key's value is never on this page, not even a fragment. Other pages link to `#providers`. */
export function ProviderKeys({
  rows,
  envKeys,
  canWrite,
  disabled,
}: {
  rows: ProviderKeyRow[];
  /** Read without the kill switch, so the page can say both. */
  envKeys: readonly string[];
  canWrite: boolean;
  /** `LLM_GATEWAY_DISABLED` is set: every key is unread until it is lifted. */
  disabled: boolean;
}) {
  const pasted = new Map(rows.map((row) => [row.provider, row]));
  const shown = PASTEABLE_PROVIDERS.filter((id) => pasted.has(id) || envKeys.includes(id));
  return (
    <div id="providers">
      {disabled && (
        <div className="px-4 py-4">
          <Alert tone="warning" title="AI is off for this whole server">
            No key is used until it is switched back on in Admin&rsquo;s own settings.
          </Alert>
        </div>
      )}
      {shown.length === 0 ? (
        <div className="px-4 py-4">
          <Alert tone="info" title="No AI provider yet">
            {canWrite ? "Add a key to turn on AI in your products." : "Ask an owner to add an AI provider."}
          </Alert>
        </div>
      ) : (
        <TableWrap stack>
          <caption className="sr-only">AI providers and what each key serves. Never the key itself.</caption>
          <THead>
            <Tr>
              <Th>Provider</Th>
              <Th>Serves</Th>
              {canWrite && <Th><span className="sr-only">Actions</span></Th>}
            </Tr>
          </THead>
          <TBody>
            {shown.map((id) => {
              const row = pasted.get(id);
              return (
                <Tr key={id}>
                  <Td className="fx-cell-primary">
                    <IdentCell
                      title={PROVIDERS[id].label}
                      sub={
                        <span className="whitespace-normal">
                          {row ? (
                            <>
                              Added by {row.addedByName ?? row.addedByEmail ?? "a removed person"}, <When value={row.addedAt} />
                              {envKeys.includes(id) && ". Used instead of the server's own key."}
                            </>
                          ) : (
                            "Set on the server"
                          )}
                        </span>
                      }
                    />
                  </Td>
                  <Td>
                    <ServicesCell provider={id} />
                  </Td>
                  {canWrite && (
                    <Td className="text-right fx-cell-end">
                      {row && (
                        <ConsoleRowActions
                          label={`Actions for the ${PROVIDERS[id].label} key`}
                          actions={[
                            {
                              label: "Remove",
                              tone: "danger",
                              action: removeLlmProviderKeyAction,
                              fields: { provider: id },
                              confirm: envKeys.includes(id)
                                ? `Remove the pasted ${PROVIDERS[id].label} key?\n\nFrom the next request the ${PROVIDERS[id].label} key set on the server is used instead.`
                                : `Remove the ${PROVIDERS[id].label} key?\n\nFrom the next request, anything that runs on a ${PROVIDERS[id].label} model is refused until a key is added again.`,
                            },
                          ]}
                        />
                      )}
                    </Td>
                  )}
                </Tr>
              );
            })}
          </TBody>
        </TableWrap>
      )}

      {canWrite && (
        <StickyDisclosure flush defaultOpen={shown.length === 0} summary="Add a key">
          {/*
           * The first key redraws this card, so "Saved" is a toast: a notice in the form would be gone before anyone
           * read it.
           */}
          <ActionForm action={saveLlmProviderKeyAction} submitLabel="Save key" tone="primary" noticeAsToast>
            <FormGrid>
              <Field label="Key" hint="Stored encrypted. Never shown again.">
                <Input name="key" type="password" required autoComplete="off" spellCheck={false} />
              </Field>
              <Field label="Provider" hint="Choose one for a DeepSeek or Moonshot key: they look like OpenAI's. An OpenAI key serves search by meaning and pictures; a Voyage key, search by meaning only.">
                <Select name="provider" defaultValue="">
                  <option value="">Recognise it from the key</option>
                  {PASTEABLE_PROVIDERS.map((id) => (
                    <option key={id} value={id}>
                      {PROVIDERS[id].label}
                    </option>
                  ))}
                </Select>
              </Field>
            </FormGrid>
          </ActionForm>
        </StickyDisclosure>
      )}
    </div>
  );
}

const SERVICE_WORDS = { chat: "chat", transcribe: "speech-to-text", speak: "voice", embed: "embeddings", image: "pictures" } as const;

function ServicesCell({ provider }: { provider: PasteableProviderId }) {
  return (
    <span className="inline-flex flex-wrap gap-1">
      {keyServices(provider).map((service) => (
        <Badge key={service} tone="neutral">
          {SERVICE_WORDS[service]}
        </Badge>
      ))}
    </span>
  );
}
