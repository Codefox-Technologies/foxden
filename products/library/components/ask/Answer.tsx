"use client";

import { useState } from "react";
import type { AskResult } from "@/lib/ask/answer";
import type { LinkEnd } from "@/lib/links/queries";
import { Button } from "@/packages/brand/react/controls";
import { Spinner } from "@/packages/brand/react/Spinner";
import { toastError } from "@/packages/brand/react/Toaster";
import { Citation } from "./Citation";
import styles from "./ask.module.css";

/** The pages left out because they hold a flagged credential: the reader may open them, so they are named. */
export function LeftOut({ pages }: { pages: LinkEnd[] }) {
  if (!pages.length) return null;
  return (
    <p className={styles.left}>
      Left out, because {pages.length === 1 ? "it holds" : "they hold"} something shaped like a credential:{" "}
      {pages.map((p, i) => (
        <span key={p.id}>
          {i > 0 && ", "}
          <a href={`/p/${p.id}`}>{p.title}</a>
        </span>
      ))}
      .
    </p>
  );
}

function PageList({ pages, label }: { pages: LinkEnd[]; label: string }) {
  return (
    <ul className={styles.reading} aria-label={label}>
      {pages.map((p) => (
        <li key={p.id}>
          <a href={`/p/${p.id}`}>{p.title}</a> · {p.space.name}
        </li>
      ))}
    </ul>
  );
}

/** What the panel shows while the pages are being read. */
export function Reading({ pages, flagged }: { pages: LinkEnd[]; flagged: LinkEnd[] }) {
  return (
    <>
      <p className={styles.working}>
        <Spinner size="sm" role="presentation" aria-hidden />
        {pages.length ? `Reading ${pages.length} ${pages.length === 1 ? "page" : "pages"}…` : "Looking for pages you can open…"}
      </p>
      {pages.length > 0 && <PageList pages={pages} label="Pages being read" />}
      <LeftOut pages={flagged} />
    </>
  );
}

type Saved = { state: "idle" } | { state: "saving" } | { state: "saved"; href: string } | { state: "failed"; message: string };

/** One answer: its claims and their citations, "nothing", or why there is none; and "Save as a page". */
export function Answer({ question, result }: { question: string; result: AskResult }) {
  const [saved, setSaved] = useState<Saved>({ state: "idle" });

  if (result.type === "refused") return <p className={styles.refused} role="alert">{result.message}</p>;

  if (result.type === "nothing") {
    return (
      <>
        <p>{result.message}</p>
        {result.closest.length > 0 && (
          <>
            <p className={styles.status}>The closest pages it read:</p>
            <PageList pages={result.closest} label="Closest pages" />
          </>
        )}
        <LeftOut pages={result.flagged} />
      </>
    );
  }

  const save = async () => {
    setSaved({ state: "saving" });
    try {
      const res = await fetch("/api/ask/save", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          answerId: result.answerId,
          question,
          claims: result.claims.map((c) => ({ text: c.text, citations: c.citations.map((x) => ({ versionId: x.versionId, quote: x.quote })) })),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { href?: string; message?: string };
      if (res.ok && body.href) return setSaved({ state: "saved", href: body.href });
      const message = body.message ?? "It could not be saved. Try again.";
      setSaved({ state: "failed", message });
      toastError("The answer was not saved", new Error(message));
    } catch (error) {
      setSaved({ state: "failed", message: "It could not be saved. Try again." });
      toastError("The answer was not saved", error);
    }
  };

  return (
    <>
      <ol className={styles.claims} aria-label="Answer">
        {result.claims.map((c, i) => (
          <li key={i} className={styles.claim}>
            <p>{c.text}</p>
            <ul className={styles.citations} aria-label="Sources">
              {c.citations.map((x, j) => (
                <Citation key={j} citation={x} />
              ))}
            </ul>
          </li>
        ))}
      </ol>
      <LeftOut pages={result.flagged} />
      <details className={styles.read}>
        <summary className={styles.status}>Read from {result.reading.length} {result.reading.length === 1 ? "page" : "pages"}</summary>
        <PageList pages={result.reading} label="Pages read" />
      </details>
      <div className={styles.actions}>
        {saved.state === "saved" ? (
          <a href={saved.href}>Open the saved page</a>
        ) : (
          <Button size="sm" onClick={save} loading={saved.state === "saving"} loadingLabel="Saving…">
            Save as a page
          </Button>
        )}
        <span role="status" className={styles.status}>
          {saved.state === "saved" ? "Saved in your personal space." : saved.state === "failed" ? saved.message : ""}
        </span>
      </div>
    </>
  );
}
