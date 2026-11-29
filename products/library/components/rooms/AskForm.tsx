"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { toastError } from "@/packages/brand/react/toast-store";
import { HOME_KEY, MAX_QUESTION } from "@/lib/rooms/visits/track";
import { readMost, roomApi, storedVisit } from "./RoomTracker";
import styles from "./visits.module.css";

/** One of the visitor's own questions here, and the answers written in the room (0045). Theirs alone. */
export interface MyQuestion {
  id: string;
  body: string;
  answeredAt: Date | null;
  replies: Array<{ id: string; body: string; by: string; at: Date }>;
}

/**
 * A visitor's question (design §11.6), on any item or the room's home: "Ask about this page",
 * above it their own questions here with the answers the room's people wrote (0045; nobody else's). It is a
 * plain form that posts to `/r/<t>/api/ask` and works with no script at all: the server answers 303 back to
 * this page at `?asked=1#ask`. With script it sends in place and names the part read most in the minute before
 * the form was first opened (the form sits after the item, so whatever is on screen while typing is its end).
 */
export function AskForm({ token, item, asked, contact, to, mail = false, questions = [], home = false, preview = false, offNote }: { /** What the switched-off form says of itself, where it is not a visitor's preview (the owner's editor). */ offNote?: string; /** Email can be sent here: only then does the answer come by email too (readiness L24). */ mail?: boolean; token: string; item: string | null; asked: string | null; contact: string | null; to: string | null; questions?: MyQuestion[]; home?: boolean; /** A manager's preview: the form as a visitor sees it, switched off, since a preview sends nothing. */ preview?: boolean }) {
  const router = useRouter();
  const section = useRef<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const done = useRef<HTMLParagraphElement>(null);
  const [state, setState] = useState<"idle" | "sending" | "sent" | "failed">(asked === "1" ? "sent" : asked === "0" ? "failed" : "idle");
  const failure = contact ? `That did not send. Try again, or write to ${contact}.` : "That did not send. Try again in a while.";

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const text = box.current?.value.trim() ?? "";
    if (!text) return box.current?.focus();
    setState("sending");
    const res = await roomApi(token, "ask", { sid: storedVisit(token), item: item ?? HOME_KEY, section: section.current ?? readMost(), body: text });
    if (res?.ok) {
      if (box.current) box.current.value = "";
      section.current = null;
      setState("sent");
      // Their question joins the list above, waiting for its answer (a page fetch records nothing).
      router.refresh();
      requestAnimationFrame(() => done.current?.focus());
    } else {
      setState("failed");
      toastError("Your question was not sent", new Error(failure));
    }
  }

  return (
    <section id="ask" className={styles.ask} aria-labelledby="ask-title">
      <h2 id="ask-title" className={styles.askTitle}>{home ? "Ask a question" : "Ask about this page"}</h2>
      <p className={styles.askHint}>
        It goes to {to ? `${to} and ` : ""}the people who made this room. Their answer shows here{mail ? ", and comes to your email" : ""}.
      </p>
      {questions.length > 0 && (
        <ul className={styles.asked} aria-label="Your questions">
          {questions.map((q) => (
            <li key={q.id} className={styles.askedItem}>
              <p className={styles.askedQuestion}>{q.body}</p>
              {q.replies.map((r) => (
                <div key={r.id}>
                  <p className={styles.askedMeta}>{r.by} answered</p>
                  <p className={styles.askedAnswer}>{r.body}</p>
                </div>
              ))}
              {!q.replies.length && <p className={styles.askedMeta}>{q.answeredAt ? "Answered" : "Not answered yet"}</p>}
            </li>
          ))}
        </ul>
      )}
      <form
        method="post"
        action={`/r/${token}/api/ask`}
        className={styles.askForm}
        onSubmit={submit}
        onFocus={() => {
          if (section.current === null) section.current = readMost();
        }}
      >
        <input type="hidden" name="item" value={item ?? HOME_KEY} />
        <label htmlFor="ask-body" className="fx-label">Your question</label>
        <textarea ref={box} id="ask-body" name="body" className={`fx-textarea ${styles.askBox}`} rows={2} placeholder={to ? `Write to ${to.split(/\s+/)[0]}…` : "Write your question…"} maxLength={MAX_QUESTION} required disabled={preview} aria-describedby={preview ? "ask-preview" : undefined} />
        {preview && (
          <p id="ask-preview" className={styles.askHint}>
            {offNote ?? "Off in a preview: a visitor writes their question here, and nothing here is sent."}
          </p>
        )}
        <div className={styles.askRow}>
          <button type="submit" className={styles.askSend} disabled={preview || state === "sending"}>
            {state === "sending" ? "Asking…" : "Ask"}
          </button>
        </div>
        {state === "sent" && (
          <p ref={done} tabIndex={-1} role="status" className={styles.askDone}>
            Thank you. Your question was sent, and its answer will show here.
          </p>
        )}
        {state === "failed" && (
          <p role="alert" className={styles.askNote}>
            {failure}
          </p>
        )}
      </form>
    </section>
  );
}
