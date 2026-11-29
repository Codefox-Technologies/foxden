"""`python3 -m unittest test_bench` from this directory. Standard library only:
the scoring and the clips bench.py and smoke.py send, without a server."""

import io
import math
import tempfile
import unittest
import wave
from pathlib import Path

from bench import CLIP, FIXTURES, MAX_WER, at_48k, bench_set, chunks_of, padded, pct, repeated, wer, wer_counts, words


def params_of(clip: bytes) -> wave._wave_params:
    with wave.open(io.BytesIO(clip)) as w:
        return w.getparams()


def frames_of(clip: bytes) -> bytes:
    with wave.open(io.BytesIO(clip)) as w:
        return w.readframes(w.getnframes())


class Wer(unittest.TestCase):
    def test_the_same_words_score_zero_whatever_the_case_and_punctuation(self):
        self.assertEqual(wer("Thanks, everyone. Let's go!", "thanks everyone let's go"), 0.0)

    def test_each_kind_of_error_counts_one(self):
        ref = "send the deck by friday"
        self.assertAlmostEqual(wer(ref, "send a deck by friday"), 1 / 5)  # substitution
        self.assertAlmostEqual(wer(ref, "send deck by friday"), 1 / 5)  # deletion
        self.assertAlmostEqual(wer(ref, "send the deck out by friday"), 1 / 5)  # insertion

    def test_a_number_glued_to_its_word_is_two_errors(self):
        self.assertAlmostEqual(wer("revenue was 2.4 million", "revenue was2.4 million"), 2 / 4)

    def test_decimals_and_percent_signs_are_kept(self):
        self.assertEqual(words("Up 18%, to 2.4."), ["up", "18%", "to", "2.4"])

    def test_nothing_heard_is_every_word_lost(self):
        self.assertEqual(wer("send the deck", ""), 1.0)

    def test_insertions_can_take_it_past_one(self):
        self.assertAlmostEqual(wer("yes", "yes yes yes"), 2.0)

    def test_an_empty_reference_wants_empty_output(self):
        self.assertEqual(wer("", ""), 0.0)
        self.assertEqual(wer("  ", "thank you"), 1.0)


class WerCounts(unittest.TestCase):
    def test_wer_is_the_ratio_of_what_it_counts(self):
        ref, hyp = "send the deck by friday", "send a deck out by friday"
        errors, total = wer_counts(ref, hyp)
        self.assertEqual((errors, total), (2, 5))
        self.assertAlmostEqual(wer(ref, hyp), errors / total)

    def test_a_set_reports_one_wer_over_all_its_words(self):
        # 1 error in 5 words and 3 in 10: the mean of the rates is 0.25,
        # the honest total is 4 over 15.
        a, b = wer_counts("one two three four five", "one two wrong four five")
        c, d = wer_counts("six seven eight nine ten eleven twelve thirteen fourteen fifteen",
                          "six seven eight nine ten fourteen fifteen")
        self.assertEqual((a, b), (1, 5))
        self.assertEqual((c, d), (3, 10))
        self.assertEqual((a + c, b + d), (4, 15))
        self.assertNotEqual(round((a / b + c / d) / 2, 6), round((a + c) / (b + d), 6))

    def test_an_empty_reference_counts_one_word(self):
        self.assertEqual(wer_counts("", ""), (0, 1))
        self.assertEqual(wer_counts("  ", "thank you"), (1, 1))


class Chunks(unittest.TestCase):
    def setUp(self):
        self.clip = repeated(CLIP, 2, 1.0)[0]  # a little over 15 s: full chunks and a remainder

    def test_every_chunk_is_exact_and_the_last_is_the_remainder(self):
        p = params_of(self.clip)
        sizes = [params_of(c).nframes for c in chunks_of(self.clip)]
        self.assertEqual(set(sizes[:-1]), {15 * p.framerate})
        self.assertLess(sizes[-1], 15 * p.framerate)
        self.assertEqual(sum(sizes), p.nframes)

    def test_the_chunk_count_is_what_the_segment_muxer_would_write(self):
        p = params_of(self.clip)
        self.assertEqual(len(chunks_of(self.clip)), math.ceil(p.nframes / (15 * p.framerate)))

    def test_the_chunks_stitch_back_to_the_recording(self):
        self.assertEqual(b"".join(frames_of(c) for c in chunks_of(self.clip)), frames_of(self.clip))

    def test_an_empty_clip_chunks_to_nothing(self):
        empty = padded(CLIP, 0.0)
        self.assertEqual(chunks_of(empty), [])


class BenchSet(unittest.TestCase):
    def test_pairs_a_wav_with_the_txt_beside_it_and_skips_the_rest(self):
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            (d / "a.wav").write_bytes(CLIP)
            (d / "a.txt").write_text("one two three")
            (d / "b.wav").write_bytes(CLIP)  # no reference: not a case
            (d / "notes.md").write_text("not audio at all")
            self.assertEqual(bench_set(d), [("a", d / "a.wav", d / "a.txt")])


class Percentile(unittest.TestCase):
    def test_nearest_rank(self):
        values = [float(v) for v in range(1, 21)]
        self.assertEqual(pct(values, 50), 10.0)
        self.assertEqual(pct(values, 95), 19.0)
        self.assertEqual(pct(values, 100), 20.0)
        self.assertEqual(pct([3.0], 95), 3.0)
        self.assertEqual(pct([], 95), 0.0)


class Clips(unittest.TestCase):
    def test_a_padded_chunk_is_exactly_the_bots_length(self):
        p = params_of(padded(CLIP, 15.0))
        self.assertEqual(p.nframes, 15 * p.framerate)

    def test_the_48k_copy_keeps_the_length_at_three_times_the_samples(self):
        src, out = params_of(CLIP), params_of(at_48k(CLIP))
        self.assertEqual(out.framerate, 48000)
        self.assertEqual(out.nframes, 3 * src.nframes)
        self.assertAlmostEqual(out.nframes / out.framerate, src.nframes / src.framerate, places=6)

    def test_a_long_recording_reports_its_length(self):
        clip, seconds = repeated(CLIP, 3, 2.0)
        p = params_of(clip)
        self.assertAlmostEqual(p.nframes / p.framerate, seconds, places=3)


class Fixtures(unittest.TestCase):
    def test_every_reference_has_its_audio_and_a_gate(self):
        refs = sorted(FIXTURES.glob("*.txt"))
        self.assertTrue(refs, "bench accuracy needs at least one fixture with a .txt reference")
        for ref in refs:
            self.assertTrue(ref.with_suffix(".wav").exists(), ref.name)
            self.assertIn(ref.stem, MAX_WER, f"{ref.name} has no MAX_WER entry in bench.py")
            self.assertTrue(words(ref.read_text()), f"{ref.name} is empty")


if __name__ == "__main__":
    unittest.main()
