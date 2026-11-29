"""`python3 -m unittest` from this directory. Standard library only.

The token stream below is what Parakeet v3 returned for a real clip: a leading
space starts a word, and punctuation arrives as its own token.
"""

import unittest

from words import FRAME_SEC, WORD_TAIL_SEC, segments_of, words_of

TOKENS = [" Hi", " ever", "y", "one", ",", " than", "ks", " for", " jo", "in", "ing", ".", " L", "et", "'", "s", " re", "vie", "w"]
STAMPS = [0.0, 0.32, 0.48, 0.64, 0.8, 1.04, 1.28, 1.44, 1.6, 1.76, 1.92, 2.08, 2.24, 2.32, 2.48, 2.56, 2.56, 2.64, 2.8]


class WordsOf(unittest.TestCase):
    def test_pieces_and_punctuation_join_their_word(self):
        words = words_of(TOKENS, STAMPS, 0.0, 3.5)
        self.assertEqual(
            [w["word"] for w in words],
            ["Hi", "everyone,", "thanks", "for", "joining.", "Let's", "review"],
        )

    def test_a_word_starts_at_its_first_token_and_ends_where_the_next_begins(self):
        words = words_of(TOKENS, STAMPS, 0.0, 3.5)
        self.assertEqual((words[1]["start"], words[1]["end"]), (0.32, 1.04))

    def test_a_word_before_a_pause_does_not_swallow_the_silence(self):
        words = words_of([" yes", " no"], [1.0, 9.0], 0.0, 10.0)
        self.assertAlmostEqual(words[0]["end"], 1.0 + WORD_TAIL_SEC)

    def test_the_last_word_never_runs_past_the_audio(self):
        words = words_of([" end"], [4.9], 0.0, 5.0)
        self.assertEqual(words[0]["end"], 5.0)

    def test_every_word_lasts_at_least_one_frame(self):
        words = words_of([" a", " b"], [2.0, 2.0], 0.0, 5.0)
        self.assertAlmostEqual(words[0]["end"] - words[0]["start"], FRAME_SEC)

    def test_a_lone_space_starts_the_next_word(self):
        # Parakeet splits digits, so a number arrives as a bare word boundary
        # and then its characters: "2.4" is " ", "2", ".", "4".
        words = words_of([" was", " ", "2", ".", "4", " million"], [0.0, 0.24, 0.32, 0.4, 0.48, 0.64], 0.0, 1.5)
        self.assertEqual([w["word"] for w in words], ["was", "2.4", "million"])
        self.assertEqual(words[1]["start"], 0.24)

    def test_offset_places_a_vad_piece_in_the_whole_file(self):
        words = words_of([" later"], [0.5], 60.0, 62.0)
        self.assertEqual(words[0]["start"], 60.5)

    def test_nothing_in_nothing_out(self):
        self.assertEqual(words_of([], [], 0.0, 1.0), [])
        self.assertEqual(words_of([" "], [0.0], 0.0, 1.0), [])


class SegmentsOf(unittest.TestCase):
    def test_one_segment_per_sentence(self):
        segs = segments_of(words_of(TOKENS, STAMPS, 0.0, 3.5))
        self.assertEqual([s["text"] for s in segs], ["Hi everyone, thanks for joining.", "Let's review"])
        self.assertEqual((segs[1]["start"], segs[1]["id"]), (2.24, 1))


if __name__ == "__main__":
    unittest.main()
