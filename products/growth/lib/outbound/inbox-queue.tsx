import { and, eq, inArray, or, isNull, sql } from "drizzle-orm";
import { HEAD } from "@/lib/brand/head";
import { ActionForm, SubmitButton } from "@/packages/brand/react/ActionForm";
import { buttonClass, Chip } from "@/packages/brand/react/controls";
import { Textarea } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";
import { Icon } from "@/packages/brand/react/icons";
import { Face } from "@/packages/brand/react/Marks";
import { leaveAloneAction, labelReplyAction, releaseReplyAction, replyStatusAction, sendBackReplyAction, sendReplyAction, suggestReplyAction } from "@/app/(app)/outreach/reply-actions";
import { ReplyDrawer } from "@/components/outbound/ReplyDrawer";
import { SourceName } from "@/components/listening/ItemFace";
import { aiNotReady } from "@/lib/ai/client";
import { underCap } from "@/lib/studio/caps";
import type { User } from "@/lib/auth/session";
import { outreachMailboxes, outreachMessages } from "@/lib/db/schema";
import type { InboxQueue } from "@/lib/inbox/queues";
import { suppressionOf } from "@/lib/audience/suppressions";
import { SUGGESTED_NOTE } from "./ai/reply";
import { INBOX_KINDS, listReplies, printOf, REPLY_LABELS } from "./replies";
import { REPLY_LABEL_WORDS, REPLY_WORDS, UNVERIFIED_WORDS } from "./words";

/** The reply is someone else's words, shown as text. */

const open = and(eq(outreachMessages.direction, "in"), inArray(outreachMessages.kind, [...INBOX_KINDS]), eq(outreachMessages.status, "open"));
const mine = (viewer: User) => or(eq(outreachMessages.assignedTo, viewer.id), isNull(outreachMessages.assignedTo));

export const outboundInboxQueue: InboxQueue = {
  key: "outreach",
  label: "Replies to your outreach",
  aside: "From the people your sequences wrote to",
  async count(dbx, viewer) {
    const [row] = await dbx.select({ n: sql<number>`count(*)::int` }).from(outreachMessages).where(and(open, mine(viewer)));
    return row?.n ?? 0;
  },
  async rows(db, viewer, { href, now }) {
    const rows = await listReplies(db, {});
    return rows
      .filter((r) => r.message.assignedTo === null || r.message.assignedTo === viewer.id || viewer.role === "admin")
      .map((r) => {
        const who = r.contactName ?? r.message.fromAddress ?? "Someone";
        const waited = Math.max(0, Math.round((now.getTime() - r.message.at.getTime()) / 3_600_000));
        return {
          id: r.message.id,
          title: r.message.kind === "unmatched" ? "A message that matched no sequence" : r.message.kind === "stop_request" ? `${who} asked to stop` : `${who} replied`,
          line: (r.message.text ?? "").split("\n").filter((l) => l.trim()).slice(0, 2).join(" "),
          meta: (
            <span className="growth-inbox-where">
              <SourceName source={r.message.channel === "whatsapp" ? "whatsapp" : "email"} network={r.message.channel === "whatsapp" ? "whatsapp" : null} label={r.message.channel === "whatsapp" ? "WhatsApp" : "Email"} />
              {[r.message.unverified ? UNVERIFIED_WORDS.chip : null, r.message.label ? REPLY_LABEL_WORDS[r.message.label] : null, waited < 1 ? "just now" : waited < 48 ? `${waited} h ago` : `${Math.round(waited / 24)} days ago`].filter(Boolean).map((part) => `, ${part}`).join("")}
            </span>
          ),
          href: href(r.message.id),
          thumb: (
            <span className="growth-inbox-face">
              <Face name={who} kind="person" hueKey={r.message.fromAddress ?? r.message.id} />
            </span>
          ),
        };
      });
  },
  async drawer(db, viewer, id, { base }) {
    const [r] = await listReplies(db, { id });
    if (!r) return null;
    const m = r.message;
    const [box] = m.mailboxId ? await db.select({ ownerId: outreachMailboxes.ownerId, address: outreachMailboxes.address }).from(outreachMailboxes).where(eq(outreachMailboxes.id, m.mailboxId)) : [];
    const sends = viewer.kind !== "agent" && (viewer.role === "admin" || box?.ownerId === viewer.id);
    const waiting = m.draft?.state === "waiting" ? m.draft : null;
    const suggest = sends && !waiting && m.channel !== "whatsapp" && (m.kind === "reply" || m.kind === "unmatched") && !!m.text?.trim() && (await underCap(db, viewer.id, "reply")) && (await aiNotReady("best")) === null;
    // One AI read before it stopped all email did not reach the list, so its button stays.
    const entry = m.label === "left_alone" && m.fromAddress ? await suppressionOf(db, m.fromAddress) : null;
    const listed = !!entry && !entry.removedAt;
    const hidden = <input type="hidden" name="reply_id" value={m.id} />;
    return (
      <ReplyDrawer title={r.contactName ? `${r.contactName} replied` : (m.fromAddress ?? "A reply")} subtitle={box ? `To ${box.address}` : m.channel === "whatsapp" ? "On WhatsApp, through Support" : undefined} closeHref={base}>
        {m.unverified ? (
          <Alert tone="warning" title={UNVERIFIED_WORDS.title}>
            {m.kind === "stop_request" ? UNVERIFIED_WORDS.stop : UNVERIFIED_WORDS.reply}
          </Alert>
        ) : null}
        {m.fromAddress && m.labelledBy === "studio" && listed ? (
          <Alert tone="info" title={REPLY_WORDS.aiReadNoTitle}>
            {REPLY_WORDS.aiReadNoBody(m.fromAddress)}
          </Alert>
        ) : null}
        <p className="growth-muted">{m.subject ?? ""}</p>
        <pre className="growth-outreach-preview-body">{m.text ?? ""}</pre>
        <div className="growth-actions">
          {REPLY_LABELS.filter((l) => l !== "left_alone").map((label) => (
            <ActionForm key={label} action={labelReplyAction}>
              {hidden}
              <input type="hidden" name="label" value={label} />
              <SubmitButton className={buttonClass({ variant: m.label === label ? "primary" : "secondary", size: "sm" })} pendingLabel="Labelling">
                {REPLY_LABEL_WORDS[label]}
              </SubmitButton>
            </ActionForm>
          ))}
          {m.label === "left_alone" ? <Chip tone="warning">{REPLY_LABEL_WORDS.left_alone}</Chip> : null}
        </div>
        {waiting ? (
          <Alert tone="info" title="An answer waits to go">
            <pre className="growth-outreach-preview-body">{waiting.text}</pre>
            {waiting.note ? <p className="growth-muted">Note: {waiting.note}</p> : null}
            {sends ? (
              <div className="growth-actions">
                <ActionForm action={releaseReplyAction}>
                  {hidden}
                  <input type="hidden" name="print" value={printOf(m, waiting.text)} />
                  <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Sending">
                    Send this reply
                  </SubmitButton>
                </ActionForm>
                <ActionForm action={sendBackReplyAction}>
                  {hidden}
                  <SubmitButton className={buttonClass({ variant: "secondary" })} pendingLabel="Sending back">
                    Send back
                  </SubmitButton>
                </ActionForm>
              </div>
            ) : (
              <p className="growth-muted">The mailbox&apos;s owner or a person who can manage {HEAD.place} lets it go.</p>
            )}
          </Alert>
        ) : m.fromAddress ? (
          <>
            <ActionForm action={sendReplyAction} messageAt="start" className="growth-stack-tight">
              {hidden}
              <label className="growth-ins-label" htmlFor={`reply-${m.id}`}>
                Your answer, from {box?.address ?? "the same mailbox"}
              </label>
              <Textarea key={m.draft?.text ?? ""} id={`reply-${m.id}`} name="text" rows={5} maxLength={5000} defaultValue={m.draft?.text ?? ""} />
              {m.draft?.note === SUGGESTED_NOTE ? <p className="growth-muted">Written by AI from the thread. Read it before you send it.</p> : null}
              <p>
                <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Sending">
                  {sends ? "Send" : "Ask to send"}
                </SubmitButton>
              </p>
            </ActionForm>
            {suggest ? (
              <ActionForm action={suggestReplyAction} messageAt="start">
                {hidden}
                <SubmitButton className={buttonClass({ variant: "ghost", size: "sm" })} pendingLabel="Writing">
                  <Icon name="sparkles" /> Suggest a reply
                </SubmitButton>
              </ActionForm>
            ) : null}
          </>
        ) : null}
        <div className="growth-actions">
          {m.label !== "left_alone" || (m.fromAddress && !listed) ? (
            <ActionForm action={leaveAloneAction}>
              {hidden}
              <SubmitButton className={buttonClass({ variant: "danger", size: "sm" })} pendingLabel="Stopping">
                {REPLY_WORDS.leaveAlone}
              </SubmitButton>
            </ActionForm>
          ) : null}
          <ActionForm action={replyStatusAction}>
            {hidden}
            <input type="hidden" name="status" value="done" />
            <SubmitButton className={buttonClass({ variant: "secondary", size: "sm" })} pendingLabel="Marking">
              Mark done
            </SubmitButton>
          </ActionForm>
        </div>
      </ReplyDrawer>
    );
  },
};
