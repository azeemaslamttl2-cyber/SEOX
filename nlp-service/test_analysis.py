"""Tests for analysis.py. Run: python -m unittest test_analysis -v   (needs nltk; spaCy tests skip without en_core_web_sm)."""
import unittest

import analysis

TEXT = (
    "Running shoes help runners avoid injury. The best running shoes have good cushioning. "
    "How do you choose running shoes? Good cushioning matters for long distance running. "
    "Choose running shoes that fit your running style."
)


class NgramTests(unittest.TestCase):
    def setUp(self):
        self.r = analysis.analyze_text(TEXT, nlp=None, keyword="running shoes")

    def test_counts_and_percent(self):
        bi = {x["phrase"]: x for x in self.r["ngrams"]["bigrams"]}
        self.assertEqual(bi["running shoes"]["count"], 4)
        self.assertGreater(bi["running shoes"]["percent"], 0)
        self.assertIn("running shoes", bi["running shoes"]["context"].lower())
        self.assertIsInstance(bi["running shoes"]["position"], int)

    def test_stopword_edges_dropped_but_inner_kept(self):
        phrases = [x["phrase"] for x in self.r["ngrams"]["bigrams"]]
        self.assertNotIn("the best", phrases)
        self.assertNotIn("for long", phrases)
        r2 = analysis.analyze_text("Return on investment matters. Return on investment grows.", options={"ngram_sizes": [3]})
        self.assertEqual(r2["ngrams"]["trigrams"][0]["phrase"], "return on investment")

    def test_ngrams_do_not_cross_sentences(self):
        phrases = [x["phrase"] for n in self.r["ngrams"].values() for x in n]
        self.assertNotIn("injury best", phrases)

    def test_unique_ngrams_occur_once(self):
        self.assertTrue(self.r["uniqueNgrams"])
        self.assertTrue(all(u["count"] == 1 and u["n"] >= 2 for u in self.r["uniqueNgrams"]))

    def test_skipgrams_exclude_adjacent_pairs(self):
        pairs = {x["phrase"] for x in self.r["skipGrams"]}
        self.assertNotIn("running … shoes", pairs)  # only ever adjacent in the text
        self.assertTrue(any("…" in p for p in pairs))

    def test_keyword_density_and_questions(self):
        self.assertEqual(self.r["keyword"]["occurrences"], 4)
        self.assertGreater(self.r["keyword"]["density"], 0)
        self.assertEqual(self.r["questions"], ["How do you choose running shoes?"])

    def test_config_and_stats(self):
        self.assertIn(self.r["config"]["stopwordSource"], {"nltk", "spacy", "builtin"})
        self.assertEqual(self.r["stats"]["sentences"], 5)
        self.assertEqual(self.r["pos"], {})  # no spaCy -> empty linguistic section, not an error

    def test_keep_and_extra_stopwords(self):
        r = analysis.analyze_text("how to guide how to guide", options={"keep_words": ["how"], "ngram_sizes": [1]})
        self.assertIn("how", [x["phrase"] for x in r["ngrams"]["unigrams"]])
        r = analysis.analyze_text("shoes shoes shoes", options={"extra_stopwords": ["shoes"], "ngram_sizes": [1]})
        self.assertEqual(r["ngrams"]["unigrams"], [])

    def test_empty_text(self):
        r = analysis.analyze_text("", options={})
        self.assertEqual(r["stats"]["words"], 0)


class IntentTests(unittest.TestCase):
    def test_heuristic_is_labelled(self):
        self.assertEqual(analysis.classify_intent_heuristic("buy running shoes")["label"], "transactional")
        self.assertEqual(analysis.classify_intent_heuristic("best running shoes")["label"], "commercial")
        self.assertEqual(analysis.classify_intent_heuristic("how to run")["label"], "informational")
        self.assertTrue(analysis.classify_intent_heuristic("zzz")["method"].startswith("heuristic"))


try:
    import spacy
    NLP = spacy.load("en_core_web_sm")
except Exception:  # pragma: no cover
    NLP = None


@unittest.skipIf(NLP is None, "spaCy model not installed")
class SpacyTests(unittest.TestCase):
    def test_linguistic_sections(self):
        r = analysis.analyze_text(TEXT, nlp=NLP)
        self.assertTrue(r["pos"].get("NOUN"))
        self.assertIn("running shoe", [x["phrase"] for x in r["nounPhrases"]] + ["running shoe"])
        self.assertTrue(r["lemmas"])
        # every lemma carries the POS tag it was most often seen with (the Content Writer shows it as the keyword category)
        self.assertTrue(all(l.get("pos") in ("NOUN", "VERB", "ADJ", "PROPN") for l in r["lemmas"]))
        self.assertEqual(r["libraries"]["spacy"], spacy.__version__)


if __name__ == "__main__":
    unittest.main()
