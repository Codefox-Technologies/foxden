import { DEN } from "@codefox/shared/email/brand-tokens.ts";
import { rgba } from "@/lib/revenue/card";

/** `./survey-module.ts` builds the same parts with the same classes in the visitor's browser: change both together. */

export const SURVEY_CARD_CSS = [
  // Written without the leading zero, so the survey module stays inside its 4,600 bytes.
  ".sv{all:initial;position:fixed;right:16px;bottom:16px;z-index:2147483645;box-sizing:border-box;width:360px;max-width:calc(100vw - 32px);max-height:calc(100vh - 32px);overflow:auto;padding:20px;border:1px solid var(--line);border-radius:12px;background:var(--surface);color:var(--ink);font-family:inherit;font-size:15px;line-height:1.45;box-shadow:0 16px 48px " + rgba(DEN.ink, 0.18).replace(",0.", ",.") + "}",
  ".bar{left:0;right:0;bottom:0;width:auto;max-width:none;max-height:40vh;border-width:1px 0 0;border-radius:0;padding:12px 16px}",
  ".sv *{box-sizing:border-box;font:inherit}",
  ".q{font-size:1.0625em;font-weight:700;margin:0 0 12px;padding-right:40px}",
  ".x{position:absolute;top:6px;right:6px;width:44px;height:44px;border:0;background:none;color:var(--muted);font-size:26px;cursor:pointer}",
  ".f{display:grid;gap:12px;margin:0;padding:0;border:0;min-width:0}",
  ".sc{display:grid;grid-template-columns:repeat(var(--n),1fr);gap:4px}",
  ".bar .m{grid-template-columns:repeat(6,1fr)}",
  ".tl{position:relative}",
  ".tl input{position:absolute;opacity:0}",
  ".tl span,.op{display:flex;align-items:center;justify-content:center;min-height:40px;border:1px solid var(--field);border-radius:6px;cursor:pointer}",
  ".tl input:checked+span{background:var(--accent);color:var(--on)}",
  ".tl input:focus-visible+span{outline:2px solid var(--focus)}",
  ".ends{display:flex;justify-content:space-between;margin:0;color:var(--muted);font-size:13px}",
  ".op{justify-content:start;gap:10px;min-height:44px;padding:8px 10px}",
  ".op input{accent-color:var(--accent)}",
  ".in{width:100%;min-height:44px;padding:8px 10px;border:1px solid var(--field);border-radius:8px;background:var(--surface);color:var(--ink);font-size:16px}",
  "textarea.in{min-height:88px}",
  ".k{margin:0;color:var(--muted);font-size:13px}",
  ".b{display:inline-flex;align-items:center;min-height:44px;padding:10px 18px;border:0;border-radius:8px;background:var(--accent);color:var(--on);font-weight:600;cursor:pointer;text-decoration:none;margin-right:8px}",
  ".sk{min-height:44px;border:0;background:none;color:var(--muted);text-decoration:underline;cursor:pointer}",
  ".n{color:var(--error)}",
  ".h,.sr{position:absolute;left:-1e4px;width:1px;overflow:hidden}",
  ":focus-visible{outline:2px solid var(--focus);outline-offset:2px}",
  "[hidden]{display:none!important}",
].join("");

export const SURVEY_CARD_WORDS = {
  close: "Close",
  send: "Send",
  skip: "Skip",
  notNow: "Not now",
  score: "Your score",
  answer: "Your answer",
  otherWords: "Your words",
  from: (company: string) => `A question from ${company}`,
  known: "We keep your answer with your details.",
  leaveName: "Leave my name off this answer",
  thanks: "Thanks",
  tooMany: "Too many answers from here just now. Try again in a minute.",
  closed: "This survey is no longer taking answers.",
  start: "Start",
  longer: "A few questions. It takes a few minutes.",
  newTab: "Open the questions in a new tab",
} as const;
