import unittest
from merge import merge_entities, clean_text, expand_to_word


def b(text, label, score=0.95, start=0):
    return {"text": text, "label": label, "score": score, "start": start, "end": start + len(text)}


def s(text, label, start=0):
    return {"text": text, "label": label, "start": start, "end": start + len(text)}


class MergeTests(unittest.TestCase):
    def test_each_entity_says_which_model_found_it_and_only_bert_has_a_score(self):
        bert = [b("Tower Tech", "ORG", score=0.91)]
        spacy = [s("March 2026", "DATE", start=30), s("Europe", "LOC", start=60)]
        out = {e["entity"]: e for e in merge_entities(bert, spacy, limit=10)}
        self.assertEqual((out["Tower Tech"]["engines"], out["Tower Tech"]["modelScore"]), (["BERT"], 0.91))
        self.assertEqual((out["March 2026"]["engines"], out["March 2026"]["modelScore"]), (["spaCy"], None))

    def test_bert_is_authoritative_for_people_orgs_places(self):
        bert = [b("Sundar Pichai", "PER", start=10), b("Daraz", "ORG", start=40), b("Lahore", "LOC", start=60)]
        spacy = [s("Sundar Pichai", "ORG", start=10), s("Daraz", "PERSON", start=40), s("Lahore", "GPE", start=60)]
        out = {e["entity"]: e["type"] for e in merge_entities(bert, spacy, limit=10)}
        self.assertEqual(out, {"Sundar Pichai": "Person", "Daraz": "Organization", "Lahore": "Location"})

    def test_spacy_supplies_dates_and_places_bert_lacks(self):
        bert = [b("Tower Tech", "ORG")]
        spacy = [s("March 2026", "DATE", start=30), s("Europe", "LOC", start=60), s("Tower Tech", "ORG")]
        out = {e["entity"]: e["type"] for e in merge_entities(bert, spacy, limit=10)}
        self.assertEqual(out["March 2026"], "Date")
        self.assertEqual(out["Europe"], "Location")
        self.assertEqual(out["Tower Tech"], "Organization")

    def test_spacy_person_and_org_not_confirmed_by_bert_are_dropped(self):
        bert = [b("Semrush", "ORG", start=20)]
        spacy = [s("SEO", "ORG", start=0), s("Semrush", "ORG", start=20), s("Gemini", "PERSON", start=50)]
        names = [e["entity"] for e in merge_entities(bert, spacy, limit=10)]
        self.assertEqual(names, ["Semrush"])

    def test_low_confidence_bert_entities_are_filtered(self):
        bert = [b("SEO", "ORG", score=0.47), b("Ahrefs", "ORG", score=0.99, start=10)]
        names = [e["entity"] for e in merge_entities(bert, [], limit=10)]
        self.assertEqual(names, ["Ahrefs"])

    def test_mentions_salience_ordering_and_limit(self):
        bert = [b("Google", "ORG", start=0), b("Google", "ORG", start=20), b("google", "ORG", start=40), b("Bing", "ORG", start=60)]
        out = merge_entities(bert, [], limit=1)
        self.assertEqual(len(out), 1)
        self.assertEqual((out[0]["entity"], out[0]["mentions"], out[0]["salience"]), ("Google", 3, 1.0))
        both = merge_entities(bert, [], limit=5)
        self.assertEqual([e["entity"] for e in both], ["Google", "Bing"])
        self.assertAlmostEqual(both[1]["salience"], 0.33, places=2)

    def test_without_bert_spacy_is_used_but_numbers_are_ignored(self):
        spacy = [s("Google", "ORG"), s("three", "CARDINAL", start=10), s("first", "ORDINAL", start=20), s("2026", "DATE", start=30)]
        out = merge_entities([], spacy, limit=10, bert_available=False)
        self.assertEqual({e["entity"] for e in out}, {"Google", "2026"})

    def test_spacy_person_org_are_kept_beyond_the_text_bert_covered(self):
        bert = [b("Semrush", "ORG", start=20)]
        spacy = [s("Semrush", "ORG", start=20), s("Ahrefs", "ORG", start=9000), s("SEO", "ORG", start=100)]
        names = [e["entity"] for e in merge_entities(bert, spacy, limit=10, bert_covered=8000)]
        self.assertEqual(sorted(names), ["Ahrefs", "Semrush"])  # SEO (inside BERT's range, unconfirmed) is dropped

    def test_expand_to_word_repairs_truncated_word_pieces(self):
        text = "said Sundar Pichai and the Google Search Console team"
        self.assertEqual(expand_to_word(text, 5, 17), (5, 18))   # "Sundar Picha" -> "Sundar Pichai"
        first = text.index("Google")
        last = first + len("Google Search Console")
        self.assertEqual(expand_to_word(text, first, last), (first, last))          # already whole
        self.assertEqual(expand_to_word(text, first, last - 1), (first, last))      # "...Consol" -> "...Console"
        self.assertEqual(expand_to_word("the Pichai", 6, 10), (4, 10))                  # start inside a word
        self.assertEqual(expand_to_word("a-b", 0, 1), (0, 1))                           # punctuation is a boundary

    def test_generic_seo_jargon_is_never_an_entity_even_when_bert_is_confident(self):
        bert = [b("SEO", "ORG", score=0.98), b("SERP", "MISC", score=0.9, start=10), b("Semrush", "ORG", start=20), b("API", "MISC", start=30)]
        names = [e["entity"] for e in merge_entities(bert, [], limit=10)]
        self.assertEqual(names, ["Semrush"])

    def test_clean_text(self):
        self.assertEqual(clean_text("  the Google   Business Profile API "), "Google Business Profile API")
        self.assertEqual(clean_text("Google's"), "Google")
        self.assertEqual(clean_text("A"), "")
        self.assertEqual(clean_text("1234"), "")

    def test_output_shape_matches_the_app(self):
        out = merge_entities([b("Ahrefs", "ORG")], [], limit=5)
        self.assertEqual(set(out[0]), {"entity", "type", "mentions", "salience", "confidence", "engines", "modelScore"})


if __name__ == "__main__":
    unittest.main()
