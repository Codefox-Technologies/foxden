"use client";

import { copyText } from "@brand/react/copy";
import { celebrate } from "@brand/react/fox-celebrate";
import { useState } from "react";
import { ClientMark, clientBrand, type ClientId } from "@/components/client-marks";

/**
 * The client picker: one button per assistant, its real mark inside, and one
 * action. A client with an install link opens it; every other copies the exact
 * line to paste there. No row, no second copy of a command, no note: the
 * button is the step. Every string a button acts on arrives as a prop, built
 * on the server from `@codefox/shared/mcp/connect.ts`.
 */
export interface ClientPickerProps {
  address: string;
  claudeUrl: string;
  cursorLink: string;
  vscodeLink: string;
  hermesLink: string;
  codexCommand: string;
  openClawCommand: string;
  deepSeekSnippet: string;
}

/** What to do next, said once a client's line is on the clipboard or its link has opened. */
const NEXT: Record<ClientId, string> = {
  claude: "Address copied. Under Add, choose Add custom connector and paste it.",
  cursor: "Approve the install in Cursor, then sign in.",
  vscode: "Choose Install in VS Code, then sign in.",
  hermes: "Choose Confirm in Hermes, then sign in.",
  openai: "Copied. Paste it in a terminal; the login step signs you in.",
  openclaw: "Copied. Paste it in a terminal; the login step opens the sign-in.",
  deepseek: "Copied. Add it to the MCP client entry in cordis.yml.",
  windsurf: "Address copied. Cascade, MCP Servers, Add Custom Server.",
  cline: "Address copied. MCP Settings, Remote Servers, Add Server.",
  antigravity: "Address copied. In the agent panel, open MCP Servers, Manage MCP Servers, and add it as a remote server.",
};

/** Grid width in twelfths, and whether the button is a featured one (the most used). */
type Shape = { "data-span": 4 | 6 | 12; "data-main"?: "" };
const main = (span: 4 | 6 | 12): Shape => ({ "data-span": span, "data-main": "" });
const plain = (span: 4 | 6 | 12): Shape => ({ "data-span": span });

export function ClientPicker(props: ClientPickerProps) {
  const [copied, setCopied] = useState<ClientId | null>(null);
  const [next, setNext] = useState<ClientId | null>(null);
  const copy = (id: ClientId, text: string) => void copyText(text).then((ok) => {
    if (!ok) return;
    celebrate();
    setCopied(id);
    setNext(id);
    setTimeout(() => setCopied((now) => (now === id ? null : now)), 2000);
  });

  const link = (id: ClientId, name: string, href: string, shape: Shape, onOpen?: () => void) => (
    <a
      key={id}
      className="fx-btn client-btn"
      {...shape}
      style={{ ["--brand" as string]: clientBrand(id) }}
      href={href}
      aria-label={`Add to ${name}`}
      target="_blank"
      rel="noopener noreferrer"
      onClick={() => { setNext(id); celebrate(); onOpen?.(); }}
    >
      <ClientMark id={id} />
      <span className="client-name">{name}</span>
      <span className="client-act" data-kind="connect">Connect</span>
    </a>
  );
  const command = (id: ClientId, name: string, text: string, shape: Shape) => (
    <button key={id} type="button" className="fx-btn client-btn" {...shape} style={{ ["--brand" as string]: clientBrand(id) }} data-copied={copied === id ? "" : undefined} aria-label={`Copy the ${name} setup`} onClick={() => copy(id, text)}>
      <ClientMark id={id} />
      <span className="client-name">{name}</span>
      <span className="client-act" data-kind="copy">{copied === id ? "Copied" : "Copy"}</span>
    </button>
  );

  return (
    <div className="client-picker">
    <section className="client-group" aria-label="Copy to connect">
      <h2 className="client-group-title">Copy to connect</h2>
      <p className="client-group-hint">Paste the command or address in your assistant, then sign in and approve.</p>
      <div className="client-grid">
        {command("claude", "Claude", props.address, main(4))}
        {command("openai", "Codex", props.codexCommand, main(4))}
        {command("openclaw", "OpenClaw", props.openClawCommand, main(4))}
        {command("antigravity", "Antigravity", props.address, plain(6))}
        {command("windsurf", "Windsurf", props.address, plain(6))}
        {command("cline", "Cline", props.address, plain(6))}
        {command("deepseek", "DeepSeek", props.deepSeekSnippet, plain(6))}
      </div>
    </section>
    <section className="client-group client-group-secondary" aria-label="Open in an app">
      <h2 className="client-group-title">Or open in an app</h2>
      <p className="client-group-hint">These install themselves when you approve in the app.</p>
      <div className="client-grid">
        {link("cursor", "Cursor", props.cursorLink, plain(12))}
        {link("vscode", "VS Code", props.vscodeLink, plain(12))}
        {link("hermes", "Hermes", props.hermesLink, plain(12))}
      </div>
    </section>
    <p className="client-next" role="status" aria-live="polite">{next ? NEXT[next] : ""}</p>
    </div>
  );
}
