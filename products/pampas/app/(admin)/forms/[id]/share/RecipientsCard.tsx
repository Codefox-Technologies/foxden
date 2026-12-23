"use client";

import { useRef, useState, useTransition } from "react";
import { Button, Chip, Select, type ChipTone } from "@/packages/brand/react/controls";
import { Person } from "@/packages/brand/react/Avatar";
import { Checkbox } from "@/packages/brand/react/Choice";
import { copyText } from "@/packages/brand/react/copy";
import { Field } from "@/packages/brand/react/Form";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { RowActions } from "@/packages/brand/react/RowActions";
import { Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { isRedirect } from "@/packages/brand/react/toast-store";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/packages/brand/react/Dialog";
import { MAIL_OFF_COPY } from "@codefox/shared/email/outcome.ts";

interface RecipientRow {
  id: string;
  email: string | null;
  name: string | null;
  authMode: string;
  singleUse: boolean;
  status: string;
  reminderCount: number;
  expiresAt: string | null;
  /** Derived on the server — plaintext tokens never live in the database. */
  link: string;
}

type AddRecipients = (
  lines: string,
  opts: { authMode: "link" | "otp"; singleUse: boolean; expiresDays?: number },
) => Promise<{ created: number; invalid: number; duplicates?: number; error?: string }>;

/** A recipient's state, as a word and an icon (canon 6). */
const STATUS: Record<string, { word: string; tone: ChipTone; icon: IconName }> = {
  created: { word: "Not sent", tone: "quiet", icon: "circle-dashed" },
  sent: { word: "Sent", tone: "info", icon: "send" },
  opened: { word: "Opened", tone: "info", icon: "eye" },
  started: { word: "Started", tone: "info", icon: "pencil" },
  submitted: { word: "Submitted", tone: "success", icon: "circle-check" },
  expired: { word: "Expired", tone: "quiet", icon: "clock" },
};

const ACCESS: Record<string, string> = { link: "Link only", otp: "Email code" };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Said when an invite was asked for on a server with no mail service: the suite's one sentence. */
const MAIL_OFF_NOTE = MAIL_OFF_COPY;

export function RecipientsCard({
  recipients,
  addRecipients,
  sendInvite,
  sendAll,
  deleteRecipient,
}: {
  recipients: RecipientRow[];
  addRecipients: AddRecipients;
  sendInvite: (recipientId: string) => Promise<{ error?: string }>;
  sendAll: () => Promise<{ sent: number; failed?: number; notTried?: number; limited?: boolean; mailOff?: boolean; error?: string }>;
  deleteRecipient: (recipientId: string) => Promise<{ error?: string }>;
}) {
  const [lines, setLines] = useState("");
  const [authMode, setAuthMode] = useState<"link" | "otp">("link");
  const [singleUse, setSingleUse] = useState(false);
  const [expiryDays, setExpiryDays] = useState("");
  const [error, setError] = useState<string>();
  const [inviting, setInviting] = useState(false);
  const [pending, startTransition] = useTransition();
  const linesRef = useRef<HTMLTextAreaElement>(null);

  const unsent = recipients.filter((r) => r.status === "created").length;
  const submitted = recipients.filter((r) => r.status === "submitted").length;

  function add() {
    setError(undefined);
    startTransition(async () => {
      try {
        const days = expiryDays.trim() === "" ? undefined : Number(expiryDays);
        const result = await addRecipients(lines, { authMode, singleUse, expiresDays: days });
        if (result.error) {
          setError(result.error);
          linesRef.current?.focus();
          return;
        }
        setLines("");
        setInviting(false);
        const notes = [
          result.duplicates ? `${plural(result.duplicates, "address", "addresses")} already invited` : "",
          result.invalid > 0 ? `${plural(result.invalid, "line")} skipped` : "",
        ].filter(Boolean);
        toast([`Added ${plural(result.created, "recipient")}`, ...notes].join("; "), { tone: result.created > 0 ? "success" : "info" });
      } catch (err) {
        if (isRedirect(err)) throw err;
        toastError("Recipients not added", err);
      }
    });
  }

  async function send(row: RecipientRow) {
    const result = await sendInvite(row.id);
    if (result.error === "email_limited") return { error: "Today's email limit is reached. Try again tomorrow." };
    if (result.error === "mail_off") {
      // The recipient exists and its personal link works; only the email could not go out.
      const copied = await copyText(row.link);
      return { error: copied ? `${MAIL_OFF_NOTE} The invite link is copied, so you can send it yourself.` : `${MAIL_OFF_NOTE} Copy the invite link and send it yourself.` };
    }
    return result;
  }

  function sendAllUnsent() {
    startTransition(async () => {
      try {
        const result = await sendAll();
        if (result.error) {
          toastError("Invites not sent", result.error);
          return;
        }
        if (result.mailOff) {
          toast("No invites went out", { tone: "info", description: `${MAIL_OFF_NOTE} Each recipient is created: copy their link from its row and send it yourself.` });
          return;
        }
        if (result.failed) {
          toastError(
            `${plural(result.failed, "invite")} could not be sent${result.sent > 0 ? `, ${result.sent} sent` : ""}`,
            result.limited
              ? "Today's email limit is reached too, so the rest can go out tomorrow. Check the addresses still marked Not sent."
              : result.notTried
              ? `Several failed in a row, so ${result.notTried} more were not tried. Check the addresses still marked Not sent, then send again.`
              : "Check the addresses still marked Not sent, then send again.",
          );
          return;
        }
        toast(
          result.limited
            ? `Sent ${result.sent} before hitting today's email limit`
            : `Sent ${plural(result.sent, "invite")}`,
          { tone: "success" },
        );
      } catch (err) {
        if (isRedirect(err)) throw err;
        toastError("Invites not sent", err);
      }
    });
  }

  return (
    <section aria-label="Recipients" className="grid gap-3">
      <SectionHead
        title="Recipients"
        count={recipients.length}
        aside={recipients.length > 0
          ? `Each has a personal link, tracked from sent to submitted: ${submitted} submitted, ${unsent} not sent yet.`
          : "Invite people by email: each gets a personal link, tracked from sent to submitted."}
        actions={(
          <>
            {unsent > 0 ? (
              <Button type="button" onClick={sendAllUnsent} disabled={pending}>
                <Icon name="send" />
                Send all unsent ({unsent})
              </Button>
            ) : null}
            <Button type="button" onClick={() => setInviting(true)}>
              <Icon name="user-plus" />
              Invite people
            </Button>
          </>
        )}
      />
      <Table caption="Recipients" stack>
        <THead>
          <Tr>
            <Th>Recipient</Th>
            <Th>Access</Th>
            <Th>Status</Th>
            <Th>Expires</Th>
            <Th width={52}><span className="fx-sr-only">Actions</span></Th>
          </Tr>
        </THead>
        <TBody>
          {recipients.length === 0
            ? <TableEmpty columns={5} bare title="No recipients yet" hint="Invite people to give each their own link." headingLevel={3} />
            : recipients.map((row) => renderRow(row))}
        </TBody>
      </Table>

      <Dialog open={inviting} onOpenChange={setInviting}>
        <DialogContent>
          <DialogTitle>Invite people</DialogTitle>
          <DialogDescription>Each gets a personal link. Nothing is sent until you press Send.</DialogDescription>
          <form
            className="mt-4 grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              add();
            }}
          >
            <Field label="People" hint="One per line: an email, optionally followed by a comma and a name." error={error}>
              <Textarea
                ref={linesRef}
                value={lines}
                placeholder="jane@client.com, Jane"
                spellCheck={false}
                onValueChange={(next) => {
                  setLines(next);
                  setError(undefined);
                }}
              />
            </Field>
            <div className="flex flex-wrap items-end gap-4">
              <Field label="Access" className="w-48">
                <Select value={authMode} onChange={(event) => setAuthMode(event.target.value as "link" | "otp")}>
                  <option value="link">Link only</option>
                  <option value="otp">Email code</option>
                </Select>
              </Field>
              <Field label="Expires in (days)" className="w-40">
                <Input type="number" min={1} value={expiryDays} placeholder="Never" onValueChange={setExpiryDays} />
              </Field>
              <Checkbox label="Single-use link" checked={singleUse} onCheckedChange={setSingleUse} />
            </div>
            <DialogFooter>
              <Button type="submit" variant="primary" disabled={pending}>Add people</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );

  function renderRow(row: RecipientRow) {
    const who = row.name || row.email || "this recipient";
    const status = STATUS[row.status] ?? { word: row.status, tone: "neutral" as ChipTone, icon: "circle" as IconName };
    return (
      <Tr key={row.id}>
        <Td>
          {row.email || row.name
            ? <Person name={row.name || row.email || ""} detail={row.name ? row.email : undefined} size="sm" />
            : "–"}
        </Td>
        <Td>{ACCESS[row.authMode] ?? row.authMode}{row.singleUse ? ", single-use" : ""}</Td>
        <Td>
          <Chip tone={status.tone} icon={<Icon name={status.icon} size={14} />}>{status.word}</Chip>
          {row.reminderCount > 0 ? <span className="fx-settings-hint">{plural(row.reminderCount, "reminder")}</span> : null}
        </Td>
        <Td>{row.expiresAt ? <LocalTime at={row.expiresAt} format="date" /> : "Never"}</Td>
        <Td align="end">
          <RowActions
            label={`Actions for ${row.email || row.name || "recipient"}`}
            actions={[
              {
                label: "Copy link",
                run: async () => ((await copyText(row.link)) ? undefined : { error: "Your browser did not allow the copy." }),
                done: "Link copied",
              },
              {
                label: row.status === "created" ? "Send" : "Resend",
                run: () => send(row),
                done: "Invite sent",
              },
              {
                label: "Delete",
                tone: "danger",
                run: () => deleteRecipient(row.id),
                confirm: {
                  title: `Delete ${who}?`,
                  message: "Their personal link stops working at once. Any response they already submitted stays in Responses.",
                  confirmLabel: "Delete recipient",
                },
                done: "Recipient deleted",
              },
            ]}
          />
        </Td>
      </Tr>
    );
  }
}
