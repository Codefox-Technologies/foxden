/**
 * The frame's half and the stylesheets are the Library's own, by import. What stands around the frame is a
 * stand-in in the real classes, about as tall as the real one, so the frame is given the size it gets
 * there.
 */
import { useState, type CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import "@/app/globals.css";
import type { FrameAnswer } from "@/components/artifacts/actions";
import { ArtifactFrame } from "@/components/artifacts/ArtifactFrame";
import { groundTone } from "@/components/artifacts/frame-messages";
import custom from "@/components/rooms/custom/custom.module.css";
import visitor from "@/components/rooms/visitor.module.css";
import type { RoomElements } from "@/lib/rooms/elements";
import { buttonClass } from "@/packages/brand/react/controls";
import { ConfirmProvider } from "@/packages/brand/react/Dialog";

export type Place = "page" | "item" | "room";

export interface PreviewPage {
  place: Place;
  title: string;
  /** The page's `frame-src` guard (csp.ts's `frameGuardPolicy`). */
  guard: string;
}

const READER = { first_name: "Sam", last_name: "Reader", name: "Sam Reader", company: "Example Company", email: "sam.reader@example.com" };

const item = (key: string, title: string, kind: string, kindWord: string) => ({ key, title, kind, kindWord, about: null, change: null, shut: false, opens: null, section: null });
const ROOM: RoomElements = {
  name: "Sample room",
  sender: { name: "Alex Sender", organisation: "Example Sender" },
  note: "Welcome, Sam. This note stands in for the one a room's owner writes.",
  items: [item("proposal", "Proposal", "pdf", "PDF"), item("pricing", "Pricing", "page", "Page")],
  ask: { on: false, to: "Alex", note: "Off in a preview: nothing here is sent." },
};

const post = (path: string, body: unknown) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

const block = (height: number): CSSProperties => ({ height, borderRadius: "var(--fx-radius)", background: "var(--fx-surface-2)" });

function Preview({ place, title, guard }: PreviewPage) {
  const [ground, setGround] = useState<string | null>(null);
  const [running, setRunning] = useState<"loading" | "running" | "off">("loading");
  const [opened, setOpened] = useState<string | null>(null);
  const frame = {
    title,
    guard,
    mint: (): Promise<FrameAnswer> => post("/_preview/frame", { place }).then((r) => r.json() as Promise<FrameAnswer>),
    report: (token: string): Promise<void> => post("/_preview/report", { token }).then(() => undefined),
    reader: READER,
  };
  const strip = (words: string, tone?: string | null) => (
    <footer className={custom.strip} data-tone={tone ?? undefined}>
      <span className={custom.stripLinks}>
        <span>{words}</span>
        <span>What this room records</span>
      </span>
    </footer>
  );

  if (place === "page")
    return (
      <div className="fx-shell">
        <aside className="fx-rail" aria-hidden />
        <header className="fx-topbar" aria-hidden />
        <main className="fx-shell-main">
          <header className="lib-topbar" aria-hidden>
            <span className="fx-work" />
          </header>
          <div className="lib-page lib-page-view lib-wide lib-record">
            <nav className="lib-topcrumbs" aria-hidden>
              <span className="lib-crumb-back">
                <span className="lib-crumb-text">Space</span>
              </span>
              <ol className="lib-crumbs">
                <li>Space</li>
                <li>
                  <span className="lib-crumb-text">{title}</span>
                </li>
              </ol>
            </nav>
            <div className="fx-head-band lib-head-band">
              <header className="fx-page-head">
                <div className="fx-page-head-text">
                  <h1 className="fx-page-title">
                    <span className="lib-title">{title}</span>
                  </h1>
                </div>
                <div className="fx-page-actions" aria-hidden>
                  <div className="lib-head-actions">
                    <span className={buttonClass({ variant: "ghost", className: "fx-btn-icon" })} />
                  </div>
                </div>
              </header>
              <p className="lib-scope lib-byline" aria-hidden>
                <span className="lib-part">
                  Edited by{" "}
                  <span className="fx-person">
                    <span className="fx-avatar fx-avatar-xs">SR</span>
                    <span className="fx-person-text">
                      <span className="fx-person-name">{READER.name}</span>
                    </span>
                  </span>
                </span>
                <span className="lib-part">Version 1</span>
              </p>
            </div>
            <div className="lib-content-card">
              <section>
                <div className="lib-artifact-page">
                  <div className="lib-artifact-view">
                    <div className="lib-artifact-tools" aria-hidden>
                      <span className={buttonClass({ size: "sm" })}>Download</span>
                    </div>
                    <ArtifactFrame {...frame} />
                  </div>
                </div>
              </section>
            </div>
          </div>
        </main>
      </div>
    );

  if (place === "item")
    return (
      <div className={`${visitor.page} ${visitor.pageWide}`} data-custom-item="">
        <header className={custom.band}>
          <span className={custom.bandBack}>
            <span className={custom.bandName}>{ROOM.name}</span>
          </span>
          <h1 className={custom.bandTitle}>{title}</h1>
          <span className={custom.bandEnd}>
            <span className={custom.bandPlace}>2 of 3</span>
          </span>
        </header>
        <main id="main" className={custom.itemMain}>
          <article className={custom.docStage} aria-label={title}>
            <ArtifactFrame {...frame} />
          </article>
          <div className={custom.column} aria-hidden>
            <div style={block(132)} />
            <div style={block(64)} />
          </div>
        </main>
        {strip(`A room from ${ROOM.sender!.organisation}`)}
      </div>
    );

  return (
    <div className={visitor.page}>
      <div className={custom.room} style={ground ? ({ "--custom-ground": ground } as CSSProperties) : undefined} data-custom-room="" data-frame={running}>
        <main id="main" className={custom.stage}>
          <h1 className="fx-sr-only">{ROOM.name}</h1>
          <ArtifactFrame
            {...frame}
            room={ROOM}
            onOpen={setOpened}
            onAsk={async () => ({ ok: false, note: ROOM.ask.note ?? "" })}
            onTone={setGround}
            onRunning={setRunning}
          />
        </main>
        {strip(opened ? `The room would open "${opened}" here` : `A room from ${ROOM.sender!.organisation}`, ground ? groundTone(ground) : null)}
      </div>
    </div>
  );
}

const page = JSON.parse(document.getElementById("preview")!.textContent!) as PreviewPage;
createRoot(document.getElementById("root")!).render(
  <ConfirmProvider>
    <Preview {...page} />
  </ConfirmProvider>,
);
