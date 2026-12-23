import type { Page } from "playwright";
import type { BotSpec } from "../../types.js";
import type { SpeakerRead as SpeakerDiagnostics } from "./meetSpeaker.js";
import type { CaptionRead } from "./meetCaptions.js";

export type JoinProgress = "waiting_admission";

export interface ChatMessage {
  id: string;
  /** "participant" when it could not be told. */
  sender: string;
  text: string;
  /** Bot clock, ISO. */
  at?: string;
}

/**
 * "no-*" names the first control it could not find; "not-verified" means the option was clicked but never
 * showed.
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

/** Codes and numbers only, for the log. */
export interface ReceiveVideoResult {
  mode: "audio-only" | "auto";
  outcome: ReceiveVideoOutcome;
  /** Closing the dialog included. */
  ms: number;
}

export interface JoinModule {
  /**
   * Resolves once admitted. `signal` fires when the caller has given up and is tearing the page down; ignoring
   * it holds the concurrency slot until the join's own deadline.
   */
  join(
    page: Page,
    spec: BotSpec,
    onProgress?: (s: JoinProgress) => void | Promise<void>,
    signal?: AbortSignal
  ): Promise<void>;
  /** Null means unknown, never "alone": a failed read must not end a live meeting. */
  participantCount(page: Page): Promise<number | null>;
  activeSpeaker(page: Page): Promise<string | null>;

  /** The strategy is a confidence signal for the CSRC name binder. */
  activeSpeakerObservation?(
    page: Page
  ): Promise<SpeakerDiagnostics | null>;

  /** Why the read did or did not resolve. Counts only, never names. */
  speakerDiagnostics?(page: Page): Promise<SpeakerDiagnostics | null>;

  /** Never throws. */
  enableCaptions?(page: Page): Promise<void>;
  /** Null when they cannot be read. */
  readCaptions?(page: Page): Promise<CaptionRead | null>;
  /**
   * Meet keeps this choice in the signed-in profile every bot shares, so a bot that set "audio-only" must
   * restore "auto" before recording video and before it leaves. Never throws; bounded in time.
   */
  setReceiveVideo?(page: Page, mode: "audio-only" | "auto"): Promise<ReceiveVideoResult>;
  leave(page: Page): Promise<void>;

  /**
   * True only on a clear end screen, where participantCount reads unknown and auto-leave would never fire.
   * Unknown must be false.
   */
  callEnded?(page: Page): Promise<boolean>;

  /** New lines since the last call. Without it, treat the platform as having no chat, not as an error. */
  readChat?(page: Page): Promise<ChatMessage[]>;
  /** True only when the message was really delivered. */
  sendChat?(page: Page, text: string): Promise<boolean>;
  /** Names as the page shows them, for matching with the invitees. Never throws, and never logged. */
  enumerateParticipants?(page: Page): Promise<string[]>;
  /**
   * The latest roster names, so `readChat` can tell an author line. Add them up over the call: somebody who left
   * still wrote their messages.
   */
  noteRoster?(page: Page, names: string[]): void;
}
