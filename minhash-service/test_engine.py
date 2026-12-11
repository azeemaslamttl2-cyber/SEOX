import unittest

import engine

# Distinct sentences, so shingle overlap reflects what was really changed.
def article(seed, n=60):
    return " ".join(f"{seed}{i} describes feature{i} of {seed} product clearly today" for i in range(n))


BASE = article("alpha")


class EngineTest(unittest.TestCase):
    def test_words_normalise_case_punctuation_and_other_scripts(self):
        self.assertEqual(engine.tokens("Héllo,  WORLD! Ａｂｃ"), ["héllo", "world", "abc"])
        self.assertEqual(engine.tokens("हिन्दी भाषा"), ["हिन्दी", "भाषा"])
        self.assertEqual(engine.tokens("اردو زبان۔"), ["اردو", "زبان"])
        self.assertEqual(len(engine.tokens("東京タワー")), 5)

    def test_shingles(self):
        self.assertEqual(engine.shingles(["a", "b", "c", "d"], 3), {"a b c", "b c d"})
        self.assertEqual(engine.shingles(["a"], 3), {"a"})
        self.assertEqual(engine.shingles([], 3), set())

    def test_signature_round_trip(self):
        m = engine.make_minhash(engine.shingles(engine.tokens(BASE), 3), 128)
        back = engine.decode(engine.encode(m), 128)
        self.assertEqual(m.jaccard(back), 1.0)
        with self.assertRaises(ValueError):
            engine.decode(engine.encode(m), 256)

    def test_identical_modified_rewritten_and_unrelated_pages(self):
        modified = BASE.replace("alpha7 describes", "alpha7 explains")
        docs = [
            {"id": 1, "text": BASE},
            {"id": 2, "text": BASE.upper()},
            {"id": 3, "text": modified},
            {"id": 4, "text": article("zulu")},
            {"id": 5, "text": " ".join(reversed(BASE.split()))},  # same words, nothing in the same order
            {"id": 6, "text": "too short to compare"},
        ]
        result = engine.analyze(docs)
        pairs = {frozenset((p["a"], p["b"])): p for p in result["pairs"]}
        self.assertTrue(pairs[frozenset((1, 2))]["identical"])
        self.assertGreater(pairs[frozenset((1, 3))]["exact"], 0.9)
        self.assertFalse(pairs[frozenset((1, 3))]["identical"])
        self.assertLess(abs(pairs[frozenset((1, 3))]["estimate"] - pairs[frozenset((1, 3))]["exact"]), 0.12)
        self.assertEqual(set(pairs), {frozenset((1, 2)), frozenset((1, 3)), frozenset((2, 3))})
        self.assertEqual(sorted(result["clusters"][0]["members"]), [1, 2, 3])
        self.assertTrue(next(d for d in result["documents"] if d["id"] == 6)["tooShort"])

    def test_unchanged_pages_reuse_their_signature_and_changed_settings_do_not(self):
        first = engine.analyze([{"id": 1, "text": BASE}])["documents"][0]
        again = {"id": 1, "text": BASE, "signature": first["signature"], "signatureKey": first["signatureKey"]}
        self.assertTrue(engine.analyze([again])["documents"][0]["reused"])
        self.assertFalse(engine.analyze([again], shingle_size=4)["documents"][0]["reused"])
        again["text"] = BASE + " one more sentence"
        self.assertFalse(engine.analyze([again])["documents"][0]["reused"])

    def test_compare_returns_shared_passages(self):
        shared = "the quick brown fox jumps over the lazy dog near the quiet river bank"
        result = engine.compare(f"{shared} {article('one', 5)}", f"{article('two', 5)} {shared}")
        self.assertEqual(result["passages"][0]["text"], shared)
        self.assertTrue(0 < result["exact"] < 0.5)


if __name__ == "__main__":
    unittest.main()
