"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import { List, ListItem } from "@/packages/brand/react/List";
import { toast } from "@/packages/brand/react/Toaster";
import { MASTODON_COPY } from "@/lib/listening/sources/words";
import "./sources.css";

export type ServersState = ActionState & { checked?: Array<{ server: string; title: string; rules: string[] }> };

export function MastodonServersDialog({
  open,
  onOpenChange,
  servers,
  offered,
  save,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  servers: readonly string[];
  /** The company account's server, offered first when it is not on the list. */
  offered: string | null;
  save: (prev: ServersState, form: FormData) => Promise<ServersState>;
}) {
  const router = useRouter();
  const [list, setList] = useState<string[]>([...servers]);
  const [adding, setAdding] = useState("");
  const [checked, setChecked] = useState<ServersState["checked"]>([]);
  const add = (host: string) => {
    const h = host.trim();
    if (h && !list.includes(h)) setList([...list, h]);
    setAdding("");
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) setList([...servers]);
        onOpenChange(next);
      }}
    >
      <DialogContent size="md" closeLabel="Close">
        <DialogTitle>{MASTODON_COPY.setUpTitle}</DialogTitle>
        <DialogDescription>{MASTODON_COPY.setUpLine}</DialogDescription>
        <ActionForm
          action={save}
          onSuccess={(state) => {
            toast(state.notice ?? "Saved.", { tone: "success" });
            setChecked(state.checked ?? []);
            router.refresh();
          }}
          footer={
            <FormActions>
              <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Checking the servers…">
                {MASTODON_COPY.save}
              </SubmitButton>
            </FormActions>
          }
        >
          <div className="growth-stack">
            {list.map((host) => (
              <input key={host} type="hidden" name="servers" value={host} />
            ))}
            {list.length ? (
              <List label={MASTODON_COPY.setUpTitle} variant="dense" className="growth-feed-list">
                {list.map((host) => (
                  <ListItem
                    key={host}
                    title={host}
                    sub={host === offered ? MASTODON_COPY.companyServer : undefined}
                    trail={
                      <Button type="button" size="sm" variant="ghost" onClick={() => setList(list.filter((h) => h !== host))}>
                        <Icon name="trash-2" size={14} />
                        Remove
                      </Button>
                    }
                  />
                ))}
              </List>
            ) : (
              <p className="growth-muted">{MASTODON_COPY.none}</p>
            )}
            {offered && !list.includes(offered) ? (
              <Button type="button" size="sm" onClick={() => add(offered)}>
                <Icon name="plus" size={14} />
                {MASTODON_COPY.addCompany(offered)}
              </Button>
            ) : null}
            <Field label={MASTODON_COPY.server} hint={MASTODON_COPY.serverHint}>
              <span className="growth-server-add">
                <Input
                  value={adding}
                  onChange={(e) => setAdding(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      add(adding);
                    }
                  }}
                  placeholder="mastodon.social"
                  autoComplete="off"
                />
                <Button type="button" onClick={() => add(adding)} disabled={!adding.trim()}>
                  Add
                </Button>
              </span>
            </Field>
            {checked?.length ? (
              <div className="growth-server-rules">
                {checked.map((c) => (
                  <section key={c.server}>
                    <h3 className="growth-try-title">{MASTODON_COPY.rulesOf(c.title)}</h3>
                    {c.rules.length ? (
                      <ol className="growth-server-rule-list">
                        {c.rules.map((rule, i) => (
                          <li key={i}>{rule}</li>
                        ))}
                      </ol>
                    ) : (
                      <p className="growth-muted">{MASTODON_COPY.noRules}</p>
                    )}
                  </section>
                ))}
              </div>
            ) : null}
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}
