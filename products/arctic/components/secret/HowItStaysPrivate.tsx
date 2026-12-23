import { AppWindow, Cpu, KeyRound, ServerOff } from "lucide-react";
import type { ReactNode } from "react";
import { Card } from "@brand/react/controls";

/** These words describe what the code does (AGENTS.md, "Encrypted meetings"): change them together. */
const STEPS: { icon: ReactNode; title: string; text: string }[] = [
  {
    icon: <AppWindow className="h-4 w-4" aria-hidden="true" />,
    title: "You choose the meeting tab",
    text: "This page listens to that tab and, if you like, your microphone. No bot joins the call.",
  },
  {
    icon: <Cpu className="h-4 w-4" aria-hidden="true" />,
    title: "Your computer writes it down",
    text: "A speech model runs inside this browser and turns what is said into text. The audio never leaves your computer, and it is not kept.",
  },
  {
    icon: <KeyRound className="h-4 w-4" aria-hidden="true" />,
    title: "Your passkey locks it",
    text: "Before anything is saved, the transcript, title and notes are encrypted on your computer (AES-256) with a key that only your passkey or your recovery code can unlock.",
  },
  {
    icon: <ServerOff className="h-4 w-4" aria-hidden="true" />,
    title: "Only the locked copy is stored",
    text: "The server keeps encrypted text it has no key for. Nobody else can read it, not your colleagues and not the people who run the server. Backups stay locked too.",
  },
];

const GOOD_TO_KNOW = [
  "Keep your recovery code safe. If you lose every passkey and the code, nobody can open these meetings again, us included.",
  "Add a second passkey on another device, so losing one doesn't lock you out.",
  "There are no AI notes, sharing or search, because the server can't read the words. You can copy the transcript yourself.",
  "The server can see that you have encrypted meetings, how many, when each was saved and how large it is. Never what is in them.",
  "The speech model downloads once from Hugging Face (about 60 MB). It is only the model: nothing from you is sent back.",
  "Nobody in the call sees a notetaker, so let people know you are taking notes.",
];

export function HowItStaysPrivate({ folded = false }: { folded?: boolean }) {
  const body = (
    <div className="flex flex-col gap-5">
      <ol className="grid gap-4 sm:grid-cols-2">
        {STEPS.map((s, i) => (
          <li key={s.title} className="flex gap-3">
            <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface-2 text-foreground">
              {s.icon}
            </span>
            <div>
              <p className="text-sm font-semibold text-foreground">
                <span className="text-muted-foreground">{i + 1}.</span> {s.title}
              </p>
              <p className="mt-1 text-sm leading-relaxed text-muted">{s.text}</p>
            </div>
          </li>
        ))}
      </ol>
      <div>
        <h3 className="text-sm font-semibold text-foreground">Good to know</h3>
        <ul className="mt-2 flex list-disc flex-col gap-1.5 pl-5 text-sm leading-relaxed text-muted">
          {GOOD_TO_KNOW.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      </div>
    </div>
  );

  if (folded) {
    return (
      <details className="rounded-md border border-border bg-surface px-4 py-3">
        <summary className="cursor-pointer text-sm font-medium text-foreground">How your meetings stay private</summary>
        <div className="mt-4">{body}</div>
      </details>
    );
  }
  return (
    <Card className="flex flex-col gap-4 p-4 sm:p-5">
      <h2 className="text-sm font-semibold text-foreground">How your meetings stay private</h2>
      {body}
    </Card>
  );
}
