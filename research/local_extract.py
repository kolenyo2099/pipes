# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = ["gliner2[local]", "trafilatura", "protobuf"]
# [[tool.uv.index]]
# name = "pytorch-cpu"
# url = "https://download.pytorch.org/whl/cpu"
# explicit = true
# [tool.uv.sources]
# torch = { index = "pytorch-cpu" }
# ///
"""Canary -> GLiNER2.5 (multilingual) entities + relations, on the CPU, no API key. What CI runs each tick.

Writes the same files as extract.py (out/haiku/{articles,mentions,relations}.csv, last_auto.json), so every later
stage reads it unchanged. A relation is kept only when one sentence of the article names both sides; that sentence
becomes its quote. Money amounts no relation explains are left to amounts.py (Haiku, only when a key is set).

    uv run local_extract.py --auto [--source out/source.csv] [--limit 20]
"""
import argparse, json, re
from datetime import datetime, timezone

from extract import OUT, STATE, store, todo_articles
from pipeline import CANARY_CSV, THRESHOLD, keep, norm

MODEL = "fastino/gliner2.5-multi-v1"
# Relation types GLiNER2 is asked for; the name becomes the relation's action. Add types here as the research needs.
RELATIONS = ["paid", "awarded contract to", "works for", "owns", "operates", "deported to", "detained in", "sued"]


def sentence_with(text, a, b):
    """The first sentence that names both a and b (case-insensitive), or ''."""
    a, b = a.casefold(), b.casefold()
    return next((s.strip() for s in re.split(r"(?<=[.!?…])\s+|\n+", text) if a in s.casefold() and b in s.casefold()), "")


def relations(found, text):
    """GLiNER2 relation output -> extract.py relation dicts. Drops generic sides ('migrants'), self-loops, unsupported pairs."""
    out, seen = [], set()
    for action, pairs in found.items():
        for p in pairs:
            head, tail = (p["head"], p["tail"]) if isinstance(p, dict) else p
            head, tail = (x["text"] if isinstance(x, dict) else x for x in (head, tail))
            key = (action, norm(head), norm(tail))
            if not (keep({"label": "", "text": head}) and keep({"label": "", "text": tail})) or key[1] == key[2] or key in seen:
                continue
            quote = sentence_with(text, head, tail)
            if quote:
                seen.add(key)
                out.append({"actor": head, "action": action, "target": tail, "amount": "", "place": "", "quote": quote})
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--auto", action="store_true", help="CI: extract the new articles and write last_auto.json")
    ap.add_argument("--limit", type=int, default=0, help="at most N new articles (0 = all)")
    ap.add_argument("--source", default=CANARY_CSV, help="Canary CSV url or path")
    ap.add_argument("--labels", help="comma-separated entity types (default: pipeline.py's LABELS)")
    a = ap.parse_args()
    if STATE.exists():  # a Haiku batch from before the switch: its articles are not in articles.csv, so they are redone here
        STATE.rename(STATE.with_suffix(".abandoned"))
    labels, todo = todo_articles(a)
    n = 0
    if todo:
        from gliner2 import AutoExtractor
        model = AutoExtractor.from_pretrained(MODEL, map_location="cpu")
        created = datetime.now(timezone.utc).isoformat(timespec="seconds")
        for i, (r, src, text, removed) in enumerate(todo, 1):
            ents = model.extract_entities_long(text, labels, threshold=THRESHOLD)["entities"]
            # a headline alone is too thin: relations from it were mostly invented ("Costa Rica sued US")
            rels = model.extract_relations_long(text, RELATIONS, threshold=THRESHOLD) if src != "title" else {}
            got = {"entities": [{"text": t, "label": k} for k, ts in ents.items() for t in ts],
                   "relations": relations(rels.get("relation_extraction", rels), text)}
            store(r, src, text, removed, got, labels, created)  # per article: a crash loses nothing already done
            n += 1
            print(f"[{i}/{len(todo)}] {src:7} {len(got['entities']):3} ents {len(got['relations']):2} rels  {r['title_or_summary'][:70]}", flush=True)
    print(f"collected {n} articles into {OUT}" if n else "nothing to do")
    if a.auto:
        OUT.mkdir(parents=True, exist_ok=True)
        (OUT / "last_auto.json").write_text(json.dumps({"action": "collected" if n else "nothing", "count": n,
            "at": datetime.now(timezone.utc).isoformat(timespec="seconds")}), "utf-8")


if __name__ == "__main__":
    main()
