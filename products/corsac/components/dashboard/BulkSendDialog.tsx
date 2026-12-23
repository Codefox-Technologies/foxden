"use client";

import { useState } from "react";
import { confirmBulkAction, previewBulkAction } from "@/app/(dashboard)/documents/bulk-actions";
import { attempt } from "@/lib/attempt";
import type { BulkPreview } from "@/lib/bulk/csv";
import { CodeBlock } from "@/packages/brand/react/CodeBlock";
import { Button, Chip } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/packages/brand/react/Dialog";
import { FileDrop } from "@/packages/brand/react/FileDrop";
import { Field, FormActions } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Textarea } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";
import { Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import styles from "./dashboard.module.css";

export default function BulkSendDialog(props: { templateId: string; header: string; maxRows: number; prefills: boolean }) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog>
      <DialogTrigger className="fx-btn">Bulk send</DialogTrigger>
      <DialogContent size="lg" closeLabel="Close" dismissible={!busy}>
        <DialogTitle>Bulk send</DialogTitle>
        <DialogDescription>
          {`Send each person on a list a document of their own: one row, one document, at most ${props.maxRows}.`}
        </DialogDescription>
        <BulkSendForm {...props} onBusyChange={setBusy} />
      </DialogContent>
    </Dialog>
  );
}

/**
 * No Send until the whole file is clean. Confirm re-checks on the server, so the preview is a courtesy, not
 * the gate.
 */
function BulkSendForm({
  templateId,
  header,
  prefills,
  onBusyChange,
}: {
  templateId: string;
  header: string;
  prefills: boolean;
  onBusyChange(busy: boolean): void;
}) {
  const [csv, setCsv] = useState("");
  const [preview, setPreview] = useState<BulkPreview | null>(null);
  const [checkedCsv, setCheckedCsv] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusyState] = useState<"check" | "send" | null>(null);
  const setBusy = (b: "check" | "send" | null) => {
    setBusyState(b);
    onBusyChange(b === "send");
  };

  function edit(text: string) {
    setCsv(text);
    // A changed file: the old verdict no longer applies.
    setPreview(null);
    setError(null);
  }

  async function pickFile(f: File | undefined) {
    if (!f) return;
    edit(await f.text());
  }

  async function check() {
    setBusy("check");
    setError(null);
    // A refusal is about the CSV, so it is the form's alert; a failed request is toasted as well.
    const res = await attempt("Could not check the rows", () => previewBulkAction(templateId, csv), { inline: true });
    setBusy(null);
    if (res.error) setError(res.error);
    else if (res.preview) {
      setPreview(res.preview);
      setCheckedCsv(csv);
    }
  }

  async function send() {
    setBusy("send");
    setError(null);
    const res = await attempt("Could not send the documents", () => confirmBulkAction(templateId, checkedCsv), {
      inline: true,
    });
    // Success redirects to the documents it is making; only a refusal comes back here.
    setBusy(null);
    if (res?.error) setError(res.error);
  }

  const bad = preview ? preview.rows.filter((r) => r.errors.length > 0).length : 0;

  const columns = preview?.rows[0] ? Object.keys(preview.rows[0].cells) : [];

  return (
    <div className={styles.formStack}>
      <p className="fx-form-hint">
        The first row is this header. Title is optional
        {prefills && ", and so is each Prefill column: it fills that field in the document (a checkbox by \u201cchecked\u201d)"}.
      </p>
      <CodeBlock code={header} label="Expected CSV header" />

      {error && (
        <Alert tone="danger" size="sm" live="assertive">
          {error}
        </Alert>
      )}

      <Field label="Recipients, as CSV">
        <Textarea rows={8} value={csv} onChange={(e) => edit(e.target.value)} spellCheck={false} textareaClassName={styles.monoValue} />
      </Field>
      <FileDrop label="Or choose a CSV file" accept=".csv,text/csv" onFiles={([f]) => void pickFile(f)} />

      <FormActions>
        <Button
          variant={preview?.ok ? "secondary" : "primary"}
          loading={busy === "check"}
          disabled={busy !== null || csv.trim() === ""}
          onClick={() => void check()}
        >
          Check rows
        </Button>
        {preview?.ok && (
          <Button variant="primary" loading={busy === "send"} disabled={busy !== null} onClick={() => void send()}>
            {`Send ${preview.rows.length} document${preview.rows.length === 1 ? "" : "s"}`}
          </Button>
        )}
      </FormActions>

      {preview && (
        <section aria-live="polite" className={styles.formStack}>
          {preview.fileErrors.length > 0 && (
            <Alert tone="danger" size="sm" live="assertive" title="The file cannot be used">
              <ul>
                {preview.fileErrors.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            </Alert>
          )}
          {preview.rows.length > 0 && (
            <>
              <Alert tone={preview.ok ? "success" : "warning"} size="sm" live="off">
                {preview.ok
                  ? `${preview.rows.length} rows, all ready. Nothing has been sent yet.`
                  : `${bad} of ${preview.rows.length} rows need fixing. Nothing is sent until every row is ready.`}
              </Alert>
              <Table caption="Rows in the file" density="compact" wide>
                <THead>
                  <Tr>
                    <Th numeric>Row</Th>
                    {columns.map((c) => (
                      <Th key={c}>{c}</Th>
                    ))}
                    <Th>Status</Th>
                  </Tr>
                </THead>
                <TBody>
                  {preview.rows.map((r) => (
                    <Tr key={r.row}>
                      <Td numeric>{r.row}</Td>
                      {columns.map((c) => (
                        <Td key={c}>{r.cells[c]}</Td>
                      ))}
                      <Td>
                        {r.errors.length === 0 ? (
                          <Chip size="sm" tone="success" icon={<Icon name="circle-check" />}>
                            Ready
                          </Chip>
                        ) : (
                          <>
                            <Chip size="sm" tone="danger" icon={<Icon name="circle-x" />}>
                              Needs fixing
                            </Chip>
                            <ul className={styles.rowErrors}>
                              {r.errors.map((e) => (
                                <li key={e}>{e}</li>
                              ))}
                            </ul>
                          </>
                        )}
                      </Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            </>
          )}
        </section>
      )}
    </div>
  );
}
