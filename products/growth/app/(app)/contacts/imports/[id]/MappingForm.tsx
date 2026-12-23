"use client";

import { useRouter } from "next/navigation";
import { ActionForm, answerOf } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { Checkbox } from "@/packages/brand/react/Choice";
import { Button, buttonClass, Card, Select } from "@/packages/brand/react/controls";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Textarea } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";
import { Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import type { StartImportState } from "./actions";

interface FileShown {
  name: string;
  rows: number;
  headers: string[];
  part?: "subscribed" | "unsubscribed" | "cleaned" | "nonsubscribed";
  preview: string[][];
}

const PART_WORDS: Record<NonNullable<FileShown["part"]>, string> = {
  subscribed: "Contacts, subscribed to the topic you choose, with when they signed up and confirmed as the evidence.",
  unsubscribed: "Contacts, with their addresses on the do-not-mail list as unsubscribed. They leave the topic you choose.",
  cleaned: "Contacts, with their addresses on the do-not-mail list as bounced.",
  nonsubscribed: "Contacts, subscribed to nothing.",
};

export function MappingForm({
  kind,
  files,
  mapping,
  fields,
  topics,
  company,
  you,
  start,
  discard,
}: {
  kind: "csv" | "mailchimp";
  files: FileShown[];
  mapping: Record<string, string>;
  fields: Array<{ value: string; label: string }>;
  topics: Array<{ id: string; name: string }>;
  company: string;
  you: string;
  start: (prev: StartImportState, form: FormData) => Promise<StartImportState>;
  discard: () => Promise<{ error?: string }>;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const headings = [...new Set(files.flatMap((f) => f.headers))].filter(Boolean);
  const sample = (h: string) =>
    files
      .flatMap((f) => {
        const i = f.headers.indexOf(h);
        return i < 0 ? [] : f.preview.map((r) => r[i] ?? "");
      })
      .filter(Boolean)
      .slice(0, 3);
  const kept = headings.filter((h) => mapping[h] === "attribute");

  return (
    <ActionForm
      action={start}
      onSuccess={() => {
        toast("The import has started", { tone: "success" });
        router.refresh();
      }}
      messageAt="end"
      footer={
        <FormActions>
          <Button
            type="button"
            variant="secondary"
            onClick={async () => {
              if (!(await confirm({ title: "Discard this upload?", message: "Nothing has been imported from it. Its files are deleted.", confirmLabel: "Discard" }))) return;
              const done = await answerOf(discard());
              if (done.error) toastError("It could not be discarded", done.error);
              else router.push("/contacts?import=1");
            }}
          >
            Discard
          </Button>
          <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Starting…">
            Start the import
          </SubmitButton>
        </FormActions>
      }
    >
      <div className="growth-stack">
        {kind === "mailchimp" ? (
          <Card>
            <CardHeader title="Mailchimp's audience export" subtitle="Recognised from its columns: nothing to map." ruled />
            <CardBody>
              <Table caption="What each file becomes" stack layout="fixed" embedded>
                <THead>
                  <Tr>
                    <Th>File</Th>
                    <Th width={90} numeric>
                      Rows
                    </Th>
                    <Th>Becomes</Th>
                  </Tr>
                </THead>
                <TBody>
                  {files.map((f) => (
                    <Tr key={f.name}>
                      <Td>{f.name}</Td>
                      <Td numeric label="Rows">
                        {f.rows}
                      </Td>
                      <Td label="Becomes" clamp={2} title={PART_WORDS[f.part ?? "subscribed"]}>
                        {PART_WORDS[f.part ?? "subscribed"]}
                      </Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
              {kept.length ? <p className="growth-muted">{`Also kept on each contact: ${kept.join(", ")}. Tags come from the TAGS column.`}</p> : null}
            </CardBody>
          </Card>
        ) : (
          <Card>
            <CardHeader title="What each column is" subtitle="One column must be the email address: it matches a contact already here." ruled />
            <CardBody>
              <Table caption="Columns" stack layout="fixed" embedded>
                <THead>
                  <Tr>
                    <Th>Column</Th>
                    <Th>First values</Th>
                    <Th width={240}>Imports as</Th>
                  </Tr>
                </THead>
                <TBody>
                  {headings.map((h) => (
                    <Tr key={h}>
                      <Td>
                        <strong>{h}</strong>
                      </Td>
                      <Td label="First values" title={sample(h).join(", ")}>
                        <span className="growth-muted">{sample(h).join(", ") || "Empty in the first rows"}</span>
                      </Td>
                      <Td label="Imports as">
                        <Select name={`map:${h}`} defaultValue={mapping[h] ?? "skip"} aria-label={`What ${h} is`} search={false}>
                          {fields.map((f) => (
                            <option key={f.value} value={f.value}>
                              {f.label}
                            </option>
                          ))}
                        </Select>
                      </Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            </CardBody>
          </Card>
        )}
        <Card>
          <CardHeader title="Where it goes, and where it came from" ruled />
          <CardBody>
            <div className="growth-stack">
              <Field label="Subscribe them to" hint="Anyone who unsubscribed from it before stays unsubscribed, and an address on the do-not-mail list stays there.">
                <Select name="topic" defaultValue="" required search={false}>
                  <option value="" disabled>
                    Choose a topic, or none
                  </option>
                  <option value="none">No topic: just bring them in</option>
                  {topics.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Where did this list come from?" hint="In a sentence, for example: people who signed up on our website's newsletter form, 2023 to 2025. It is kept with every contact it brings in." required>
                <Textarea name="statement" rows={3} maxLength={500} required />
              </Field>
              <Checkbox
                name="consent"
                value="yes"
                required
                label={`These people agreed to hear from ${company}.`}
                description={`Recorded as yours, ${you}, with the date and time you start the import.`}
              />
              <Alert tone="info" role="note" live="off">
                An import is only for people who agreed to hear from you. Mail to a bought or scraped list is spam, and it is what gets a sender blocked.
              </Alert>
            </div>
          </CardBody>
        </Card>
      </div>
    </ActionForm>
  );
}
