"""Combine BERT NER and spaCy NER results into one entity list (pure Python, no model imports).

BERT (dslim/bert-base-NER) is more accurate for people, organizations and places, but only knows
PER / ORG / LOC / MISC. spaCy is fast and also knows dates, money, events, products, etc., but its small
model mislabels some names (e.g. a person as ORG, "SEO" as ORG). So:

* BERT is authoritative for PER / ORG / LOC / MISC (above a confidence threshold).
* spaCy only contributes labels BERT cannot produce (DATE, TIME, MONEY, ...), plus places BERT did not see.
* spaCy PERSON / ORG that BERT did not confirm are dropped (that is where its false positives are).
* If BERT is unavailable, spaCy alone is used (minus pure numbers).
"""
import re
from collections import OrderedDict

MIN_BERT_SCORE = 0.75

TYPE_MAP = {
    "PER": "Person", "PERSON": "Person",
    "ORG": "Organization",
    "LOC": "Location", "GPE": "Location", "FAC": "Location",
    "MISC": "Named Entity",
    "NORP": "Group",
    "DATE": "Date", "TIME": "Date",
    "MONEY": "Money", "PERCENT": "Number",
    "EVENT": "Event", "PRODUCT": "Product", "WORK_OF_ART": "Work", "LAW": "Law", "LANGUAGE": "Language",
}

# spaCy labels kept when BERT is available (everything BERT cannot say, plus places).
SPACY_EXTRA = {"DATE", "TIME", "MONEY", "PERCENT", "EVENT", "PRODUCT", "WORK_OF_ART", "LAW", "LANGUAGE", "NORP", "FAC", "GPE", "LOC"}
# Generic SEO / web jargon is a topic, not an entity: models sometimes tag these as organizations.
JARGON = {
    "seo", "sem", "serp", "serps", "sge", "api", "apis", "url", "urls", "html", "css", "cms", "ctr", "kpi", "roi",
    "backlink", "backlinks", "ppc", "cpc", "b2b", "b2c", "ux", "ui", "faq", "faqs",
}

# spaCy numeric labels that are noise for SEO use.
SPACY_NOISE = {"CARDINAL", "ORDINAL", "QUANTITY"}


def clean_text(value):
    text = re.sub(r"\s+", " ", str(value or "")).strip()
    text = re.sub(r"^(the|The|THE)\s+", "", text)
    text = re.sub(r"(?:'s|’s)$", "", text)
    text = text.strip(" \t\r\n.,;:!?\"'()[]{}")
    if len(text) < 2 or re.fullmatch(r"[\d\W_]+", text) and not re.search(r"[A-Za-z]{3,}|\b(19|20)\d{2}\b", text):
        return ""
    return text


def expand_to_word(text, start, end):
    """BERT sometimes cuts the last word-piece off a name ("Sundar Picha"): widen the span to whole words."""
    while start > 0 and text[start - 1].isalnum() and text[start].isalnum():
        start -= 1
    while end < len(text) and text[end].isalnum() and text[end - 1].isalnum():
        end += 1
    return start, end


def _overlaps(start, end, spans):
    return any(start < e and s < end for s, e in spans)


def merge_entities(bert, spacy_ents, limit=40, bert_available=True, min_score=MIN_BERT_SCORE, bert_covered=None):
    accepted = []  # (text, label, score, start, end, engine)
    bert_spans = []

    for item in bert or []:
        if float(item.get("score", 0)) < min_score:
            continue
        accepted.append((item["text"], item["label"], float(item["score"]), item["start"], item["end"], "BERT"))
        bert_spans.append((item["start"], item["end"]))

    for item in spacy_ents or []:
        label = item["label"]
        if label in SPACY_NOISE:
            continue
        if bert_available:
            if label not in SPACY_EXTRA:
                # PERSON / ORG etc.: BERT decides where it looked; beyond that (long pages) spaCy is all we have.
                if bert_covered is None or item["start"] < bert_covered:
                    continue
            if label in ("GPE", "LOC", "FAC", "NORP") and _overlaps(item["start"], item["end"], bert_spans):
                continue
        accepted.append((item["text"], label, 0.7, item["start"], item["end"], "spaCy"))

    table = OrderedDict()
    for text, label, score, _start, _end, engine in accepted:
        name = clean_text(text)
        if not name or name.lower() in JARGON:
            continue
        key = name.lower()
        entry = table.get(key)
        if entry is None:
            entry = table[key] = {"entity": name, "type": TYPE_MAP.get(label, "Named Entity"), "mentions": 0, "confidence": 0.0,
                                  "engines": [], "modelScore": None}
        entry["mentions"] += 1
        entry["confidence"] = max(entry["confidence"], round(score, 2))
        if engine not in entry["engines"]:
            entry["engines"].append(engine)
        if engine == "BERT":  # spaCy gives no probability, so only a BERT score is reported as one
            entry["modelScore"] = max(entry["modelScore"] or 0.0, round(score, 2))

    ranked = sorted(table.values(), key=lambda e: (-e["mentions"], -e["confidence"], e["entity"].lower()))[: max(1, int(limit))]
    top = max([e["mentions"] for e in ranked], default=1)
    for e in ranked:
        e["salience"] = round(e["mentions"] / top, 2)
    return ranked
