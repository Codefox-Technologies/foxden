"""Parakeet's subword tokens to the OpenAI `words` and `segments` shapes.

Kept free of the model and the web framework so its tests run with nothing
but the standard library (`python3 -m unittest` in this directory).
"""

from __future__ import annotations

import re

# Parakeet's encoder emits one frame per 80 ms, and the token timestamps it
# gives are frame starts. A word's end is the next word's start, but never
# more than this past its last token, so a word before a pause does not
# stretch across the silence.
FRAME_SEC = 0.08
WORD_TAIL_SEC = 0.32

def words_of(tokens: list[str], stamps: list[float], offset: float, limit: float) -> list[dict]:
    """Group Parakeet's subword tokens into words. A token that starts with a
    space starts a new word; anything else (a word piece, punctuation) extends
    the current one. That includes a lone space, which is how a number begins
    (Parakeet splits digits: "2.4" is " ", "2", ".", "4"), so the word starts
    at the space. Times are seconds from the start of the file."""
    words: list[dict] = []
    for tok, t in zip(tokens, stamps):
        at = offset + t
        if not words or tok.startswith(" "):
            words.append({"word": tok.strip(), "start": at, "last": at})
        else:
            words[-1]["word"] += tok.strip()
            words[-1]["last"] = at
    words = [w for w in words if w["word"]]
    for i, w in enumerate(words):
        cap = w["last"] + WORD_TAIL_SEC
        nxt = words[i + 1]["start"] if i + 1 < len(words) else limit
        end = max(w["start"] + FRAME_SEC, min(cap, nxt, limit))
        w["start"], w["end"] = round(w["start"], 3), round(end, 3)
        del w["last"]
    return words


_SENTENCE_END = re.compile(r"[.?!]$")


def segments_of(words: list[dict]) -> list[dict]:
    """Phrase-level segments: a sentence each, split where a word closes one."""
    segments: list[dict] = []
    current: list[dict] = []
    for w in words:
        current.append(w)
        if _SENTENCE_END.search(w["word"]):
            segments.append(current)
            current = []
    if current:
        segments.append(current)
    return [
        {
            "id": i,
            "start": seg[0]["start"],
            "end": seg[-1]["end"],
            "text": " ".join(w["word"] for w in seg),
        }
        for i, seg in enumerate(segments)
    ]


# Arabic comes back without full stops, so a phrase also ends at a pause or
# once it is this long: whoever reads the segments names one speaker for each.
PHRASE_PAUSE_SEC = 0.6
PHRASE_MAX_SEC = 8.0
_ARABIC_SENTENCE_END = re.compile(r"[.?!؟۔]$")


def phrases_of(words: list[dict]) -> list[dict]:
    """`segments_of`'s shape (ids aside) for a decoder that does not punctuate."""
    phrases: list[dict] = []
    ended = True
    for w in words:
        last = phrases[-1] if phrases else None
        if ended or w["start"] - last["end"] > PHRASE_PAUSE_SEC or w["end"] - last["start"] > PHRASE_MAX_SEC:
            phrases.append({"start": w["start"], "end": w["end"], "text": w["word"]})
        else:
            last["end"] = w["end"]
            last["text"] += " " + w["word"]
        ended = bool(_ARABIC_SENTENCE_END.search(w["word"]))
    return phrases
