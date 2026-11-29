import type { Page } from "playwright";
import type { BotSpec } from "../../types.js";
import type { SpeakerRead as SpeakerDiagnostics } from "./meetSpeaker.js";
import type { CaptionRead } from "./meetCaptions.js";

/**
 * Each platform implements the same small surface so the real worker is
 * platform-agnostic. Selectors here are the brittle part — meeting UIs change,
 * so these are the maintenance hot-spots.
 */
/** Progress signals a join flow can emit before it's admitted. */
export type JoinProgress = "waiting_admission";

/** One in-call text chat line, as read off the meeting UI. */
export interface ChatMessage {
  /** Best-effort dedup key (the module tracks its own read position). */
  id: string;
  /** Display name of the sender when the module could attribute the line;
   * the generic "participant" when it could not. */
  sender: string;
  text: string;
  /** ISO of when the module read the line off the UI (bot clock). */
  at?: string;
}

/**
 * How far a `setReceiveVideo` click-through got. "applied" and "already" are
 * the successes; each "no-*" names the first control it could not find, which
 * is where to look when Meet's settings churn; "not-verified" means it chose
 * the option but the control never showed it; "error" is anything thrown.
 */
export type ReceiveVideoOutcome =
  | "applied"
  | "already"
  | "no-menu"
  | "no-settings"
  | "no-video-tab"
  | "no-control"
  | "no-option"
  | "not-verified"
  | "error";

/** What `setReceiveVideo` did, for a numbers-and-codes-only log line. */
export interface ReceiveVideoResult {
  mode: "audio-only" | "auto";
  outcome: ReceiveVideoOutcome;
  /** Wall time of the attempt, closing the dialog included. */
  ms: number;
}

export interface JoinModule {
  /**
   * Navigate + complete the join flow; resolve once admitted to the call.
   * `onProgress` reports intermediate states (e.g. waiting for host admission)
   * so the app can show them live. `signal` fires when the caller has given up
   * (DELETE /bots/:id, meeting hard-cap) and is already tearing the page down —
   * honouring it is what stops a cancelled join from holding its concurrency slot
   * until the flow's own deadline. Both are optional and trailing, so a platform
   * that ignores either still satisfies this interface unchanged.
   */
  join(
    page: Page,
    spec: BotSpec,
    onProgress?: (s: JoinProgress) => void | Promise<void>,
    signal?: AbortSignal
  ): Promise<void>;
  /**
   * Best-effort count of people in the call (to auto-leave when alone). Returns
   * `null` when it can't read the count — callers must treat that as "unknown",
   * NOT "alone", or a scrape miss silently ends a live meeting.
   */
  participantCount(page: Page): Promise<number | null>;
  /** Best-effort name of whoever is currently speaking, for transcript labels. */
  activeSpeaker(page: Page): Promise<string | null>;

  /**
   * The full active-speaker observation, including which DOM strategy resolved
   * it. Google Meet's CSRC/name binder uses the strategy as a confidence signal;
   * platforms that omit this keep using `activeSpeaker` exactly as before.
   */
  activeSpeakerObservation?(
    page: Page
  ): Promise<SpeakerDiagnostics | null>;

  /**
   * Best-effort diagnostic snapshot of the active-speaker read: the same DOM scan
   * as `activeSpeaker` but returning WHY it did or didn't resolve (caption region
   * found? badge count? tile/roster counts?). The worker logs this once when
   * attribution is stuck so a Meet-DOM churn is a targeted selector fix rather
   * than a silent slide back to "Speaker". Counts only, never names. Optional.
   */
  speakerDiagnostics?(page: Page): Promise<SpeakerDiagnostics | null>;

  /**
   * Best-effort: turn on the platform's live captions, whose lines are labelled
   * with the real speaker name — the signal `activeSpeaker` reads for
   * attribution. Called once after admission. Never throws; a platform without
   * caption support (or where it fails) simply omits it and `activeSpeaker`
   * falls back to its other signals. Optional.
   */
  enableCaptions?(page: Page): Promise<void>;
  /**
   * Best-effort: the live-caption lines on screen now (speaker and words), or
   * null when they cannot be read. Used to fill a chunk whose own speech to
   * text failed. Optional; only Meet implements it.
   */
  readCaptions?(page: Page): Promise<CaptionRead | null>;
  /**
   * Best-effort: set how much participant video the platform sends this bot.
   * "audio-only" stops every tile being streamed to (and decoded by) a page
   * nobody watches, which is most of a bot's CPU in a busy call (#1463);
   * "auto" puts the platform default back. Meet-only for now, and only behind
   * the default-off BOT_MEET_AUDIO_ONLY setting: Meet keeps the choice in the
   * signed-in profile every bot shares, so a bot that applied "audio-only"
   * must restore "auto" before recording video and before it leaves. Never
   * throws and returns in bounded time; `outcome` says how far it got.
   * Optional; a platform without it keeps receiving video as before.
   */
  setReceiveVideo?(page: Page, mode: "audio-only" | "auto"): Promise<ReceiveVideoResult>;
  /** Leave the call cleanly if possible. */
  leave(page: Page): Promise<void>;

  /**
   * Best-effort: has the call clearly ENDED for this bot — ejected, or everyone
   * left and Meet swapped the call for its post-call screen ("Return to home
   * screen" / "You've been removed", the star-rating prompt)? On that screen
   * `participantCount` reads UNKNOWN (never "alone"), so the auto-leave watcher
   * would otherwise poll a dead page until the hard cap — holding a concurrency
   * slot and spamming failure logs. Returns true only on an unambiguous
   * end-screen marker; unknown/still-live must be false. Optional: a platform
   * that omits it just relies on participant-count auto-leave as before.
   */
  callEnded?(page: Page): Promise<boolean>;

  /**
   * Best-effort read of new in-call chat lines since this module last polled
   * `page` (it tracks its own read position, keyed off the page). Optional —
   * a platform with no chat support simply omits it, and callers must treat a
   * missing method as "no chat", not an error. All three platforms implement
   * it today; the option remains for the next one that cannot.
   */
  readChat?(page: Page): Promise<ChatMessage[]>;
  /**
   * Best-effort: post one message into the in-call chat. Returns whether the
   * message was actually delivered — chat may be locked down or the panel
   * unreadable, in which case the caller should NOT report success (see the
   * false-positive log this replaced in real.ts). Omit where unsupported.
   */
  sendChat?(page: Page, text: string): Promise<boolean>;
  /**
   * Best-effort: read the meeting UI's participant roster and return every
   * visible attendee name as the platform's UI renders it. Called every ~30s
   * from the worker loop while in-call, so the app can reconcile names with
   * the calendar invitee list and auto-seed speaker renames.
   *
   * Never throws — returns `[]` on any error. Optional; a platform with no
   * roster support simply omits it. Names are UI-visible and never logged
   * verbatim.
   */
  enumerateParticipants?(page: Page): Promise<string[]>;
  /**
   * Feed the module the latest roster scrape (the same names the worker sends
   * to the app), so `readChat` can attribute chat lines to real senders — a
   * flat text read can only recognise an author line by knowing the names in
   * the call. Accumulates across the call (someone who left still authored
   * their messages). Optional and advisory: a module that omits it keeps
   * returning the generic "participant" sender.
   */
  noteRoster?(page: Page, names: string[]): void;
}
