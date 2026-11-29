import { describe, it, expect } from "vitest";
import { cleanTranscript, collapseRuns, isHallucinated } from "./hallucination.js";

/** Both captured verbatim from a live call — the loop punctuates with commas. */
const LIVE_COMMA_LOOP = "8, " + "8, ".repeat(78) + "8";
const LIVE_SPEECH_THEN_LOOP =
  "So please come to me, 1, 2, 3, 4, 5, 5, " + "8, ".repeat(78) + "8";

/** Captured verbatim from bot_ca918cbe3a78 on a live call — silence, 26 repeats. */
const LIVE_SILENCE_HALLUCINATION =
  "Okay. Okay. Okay. Okay. Okay. Okay. Okay. Okay. Okay. Okay. Okay. Okay. Okay. " +
  "Okay. Okay. Okay. Okay. Okay. Okay. Okay. Okay. Okay. Okay. Okay. Okay. Okay.";

/** Real speech from the same call, which must survive untouched. */
const LIVE_REAL_SPEECH = [
  "Hello, all you doing hope everything as well, so that's it",
  "where can I find the actual content?",
];

describe("isHallucinated", () => {
  it("catches the repetition the live call actually produced", () => {
    expect(isHallucinated(LIVE_SILENCE_HALLUCINATION)).toBe(true);
  });

  it("keeps the real speech from that same call", () => {
    for (const line of LIVE_REAL_SPEECH) expect(isHallucinated(line)).toBe(false);
  });

  it("catches whisper's stock captions when they stand alone", () => {
    for (const artefact of [
      "Thanks for watching!",
      "thank you for watching",
      "Please subscribe",
      "[BLANK_AUDIO]",
      "(music)",
      "[ Silence ]",
      "[Applause]",
    ]) {
      expect(isHallucinated(artefact)).toBe(true);
    }
  });

  it("keeps a one-word turn a person really says", () => {
    // The filter runs per attributed run and per lane utterance, so a closing
    // "Bye." is often the whole input. It used to be deleted.
    for (const turn of ["Bye.", "Bye!", "bye", "Music.", "Silence.", "Applause.", "Inaudible."]) {
      expect(isHallucinated(turn)).toBe(false);
      expect(cleanTranscript(turn)).toBe(turn);
    }
  });

  it("still catches annotations when they are bracketed", () => {
    for (const annotation of ["[Music]", "(applause)", "(inaudible)", "[ no speech ]", "blank_audio"]) {
      expect(isHallucinated(annotation)).toBe(true);
    }
  });

  it("keeps a stock phrase used as real speech", () => {
    // The artefacts only damn a chunk when they are the whole of it — mid
    // sentence they are just words someone said.
    expect(isHallucinated("Thanks for watching the demo, I'll send the deck over.")).toBe(false);
    expect(isHallucinated("Bye for now, talk tomorrow.")).toBe(false);
  });

  it("treats empty or whitespace-only output as nothing", () => {
    expect(isHallucinated("")).toBe(true);
    expect(isHallucinated("   \n ")).toBe(true);
  });

  it("keeps a person genuinely repeating themselves a few times", () => {
    // The line this filter must not cross: brief repetition is human.
    expect(isHallucinated("Okay. Okay. Okay.")).toBe(false);
    expect(isHallucinated("Yeah. Yeah.")).toBe(false);
    expect(isHallucinated("No no no, that's not what I meant.")).toBe(false);
  });

  it("keeps a long line repeated verbatim", () => {
    // Likelier a read-back than a decoder loop, so repetition alone is not
    // enough once the phrase is long.
    const readBack = "The postcode is SW1A 2AA. ".repeat(6);
    expect(isHallucinated(readBack)).toBe(false);
  });

  it("keeps a normal meeting exchange", () => {
    expect(
      isHallucinated(
        "Right, so the blocker is getting the bot to join reliably. Let's lock scope today."
      )
    ).toBe(false);
  });
});

describe("comma-punctuated loops", () => {
  it("catches a loop that never reaches a full stop", () => {
    // The gap this filter shipped with: splitting only on .!? made this one
    // long phrase, so the repeat check never saw a repeat.
    expect(isHallucinated(LIVE_COMMA_LOOP)).toBe(true);
    expect(cleanTranscript(LIVE_COMMA_LOOP)).toBe("");
  });

  it("keeps the sentence a loop interrupted, and trims the loop", () => {
    // Real speech, then the decoder falls in. Dropping the chunk would lose the
    // sentence; the loop is what has to go.
    const cleaned = cleanTranscript(LIVE_SPEECH_THEN_LOOP);
    expect(cleaned).toBe("So please come to me, 1, 2, 3, 4, 5, 5, 8, 8, 8");
  });

  it("keeps a genuine count, whose numbers don't repeat", () => {
    expect(isHallucinated("Five, six, seven, eight.")).toBe(false);
    expect(cleanTranscript("1, 2, 3, 4, 5")).toBe("1, 2, 3, 4, 5");
  });
});

describe("collapseRuns", () => {
  it("leaves emphasis alone", () => {
    expect(collapseRuns("no no no, that's not what I meant")).toBe(
      "no no no, that's not what I meant"
    );
  });

  it("trims a run to three, punctuation and all", () => {
    expect(collapseRuns("yeah, yeah, yeah, yeah, yeah, yeah, okay")).toBe("yeah, yeah, yeah, okay");
  });

  it("leaves ordinary speech untouched", () => {
    const line = "Right, so the blocker is getting the bot to join reliably.";
    expect(collapseRuns(line)).toBe(line);
  });
});

describe("cleanTranscript", () => {
  it("drops a hallucinated chunk to the loop's existing empty signal", () => {
    expect(cleanTranscript(LIVE_SILENCE_HALLUCINATION)).toBe("");
    expect(cleanTranscript("[BLANK_AUDIO]")).toBe("");
  });

  it("passes real speech through, trimmed", () => {
    expect(cleanTranscript("  where can I find the actual content?  ")).toBe(
      "where can I find the actual content?"
    );
  });
});
