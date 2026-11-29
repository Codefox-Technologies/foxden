"use client";
/**
 * Two editors joined by an in-memory relay (two Y.Docs exchanging updates, two awarenesses), so
 * two-session behaviour is testable without the collab service. The relay can be paused to make
 * two people's edits concurrent. `window.libraryLab` and the two `markdown-*` blocks are what the
 * tests read and drive.
 */
import { useEffect, useMemo, useState } from "react";
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";
import { PageEditor, type PageOption } from "@/components/editor/PageEditor";
import type { Mentionable } from "@/lib/comments/people";
import { applyMarkdownToYDoc, yDocToMarkdown } from "@/lib/doc/codec";
import styles from "./lab.module.css";

const RELAY = Symbol("relay");

const PAGES: PageOption[] = ["Pricing", "Price book 2026-09", "Onboarding", "Security review", "Sales playbook"]
  .map((title) => ({ target: title, title }));

/** Who `@` offers in the lab: as a page offers the people who can read it. */
const PEOPLE: Mentionable[] = [["Bea Reader", "bea@example.com"], ["Cal Jones", "cal@example.com"], ["Dee Okafor", "dee@example.com"], ["Eve Marsh", "eve@example.com"]]
  .map(([name, email]) => ({ id: `usr_${name!.split(" ")[0]!.toLowerCase()}`, name: name!, email: email! }));

function createRelay() {
  const docs = { a: new Y.Doc(), b: new Y.Doc() };
  const awareness = { a: new Awareness(docs.a), b: new Awareness(docs.b) };
  let paused = false;
  const held: [Y.Doc, Uint8Array][] = [];
  const pipe = (from: Y.Doc, to: Y.Doc) => from.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin === RELAY) return;
    if (paused) held.push([to, update]);
    else Y.applyUpdate(to, update, RELAY);
  });
  pipe(docs.a, docs.b);
  pipe(docs.b, docs.a);
  const pipeAwareness = (from: Awareness, to: Awareness) => from.on("update", ({ added, updated, removed }: Record<string, number[]>, origin: unknown) => {
    if (origin !== RELAY) applyAwarenessUpdate(to, encodeAwarenessUpdate(from, [...added!, ...updated!, ...removed!]), RELAY);
  });
  pipeAwareness(awareness.a, awareness.b);
  pipeAwareness(awareness.b, awareness.a);
  return {
    docs,
    awareness,
    pause: () => { paused = true; },
    resume: () => { paused = false; held.splice(0).forEach(([to, update]) => Y.applyUpdate(to, update, RELAY)); },
  };
}

declare global {
  interface Window {
    libraryLab?: {
      markdown: (session: "a" | "b") => string;
      load: (md: string) => void;
      pause: () => void;
      resume: () => void;
    };
  }
}

export function EditorLab() {
  const relay = useMemo(createRelay, []);
  const [markdown, setMarkdown] = useState({ a: "", b: "" });

  useEffect(() => {
    const read = () => setMarkdown({ a: yDocToMarkdown(relay.docs.a), b: yDocToMarkdown(relay.docs.b) });
    relay.docs.a.on("update", read);
    relay.docs.b.on("update", read);
    window.libraryLab = {
      markdown: (session) => yDocToMarkdown(relay.docs[session]),
      load: (md) => applyMarkdownToYDoc(relay.docs.a, md),
      pause: relay.pause,
      resume: relay.resume,
    };
    return () => { relay.docs.a.off("update", read); relay.docs.b.off("update", read); };
  }, [relay]);

  const session = (key: "a" | "b", name: string) => (
    <section className={`fx-card ${styles.session}`} aria-labelledby={`session-${key}`}>
      <h2 id={`session-${key}`} className="fx-card-title">Session {key.toUpperCase()}: {name}</h2>
      <div data-session={key}>
        <PageEditor
          ydoc={relay.docs[key]}
          awareness={relay.awareness[key]}
          user={{ name }}
          editable
          label={`Page, session ${key.toUpperCase()}`}
          onUploadImage={async (file) => `/lab-uploads/${encodeURIComponent(file.name)}`}
          searchPages={async (query) => PAGES.filter((p) => p.title.toLowerCase().includes(query.toLowerCase()))}
          mentionPeople={async () => PEOPLE}
        />
      </div>
      <h3 className="fx-eyebrow">Markdown</h3>
      <pre className={styles.markdown} data-testid={`markdown-${key}`}>{markdown[key]}</pre>
    </section>
  );

  return (
    <main className={styles.lab}>
      <h1 className="fx-page-title">Editor lab</h1>
      <div className={styles.sessions}>
        {session("a", "Ada")}
        {session("b", "Ben")}
      </div>
    </main>
  );
}
