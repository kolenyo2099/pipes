from pipeline import chunks, keep, label, norm

assert label({"text": "Imperial Valley Gateway Center LLC", "label": "non-profit organization"}) == "company"
assert label({"text": "Thomas Greg & Sons S.A.", "label": "organization"}) == "company"
assert label({"text": "Coco", "label": "person"}) == "person"  # 'co' suffix needs a word before it
assert label({"text": "Acme LLC", "label": "organization"}, ["person", "organization"]) == "organization"  # no company type wanted
assert not keep({"text": "lawyers", "label": "company"})
assert keep({"text": "ICE", "label": "government agency"}) and keep({"text": "last week", "label": "date"})

assert norm("GEO Group, Inc.") == "geo group"
assert norm("The GEO Group") == "geo group"
assert norm("CoreCivic") == "corecivic"
assert norm("Avelo Airlines Co. Ltd") == "avelo airlines"
assert norm("AT&T") == "at&t"

text = "a " * 450 + "\n" + "b " * 10
cs = chunks(text, max_words=200)
assert [len(c.split()) for c in cs] == [200, 200, 60], [len(c.split()) for c in cs]
assert chunks("") == []
from local_extract import relations, sentence_with
txt = "ICE paid CSI Aviation $5 million. Migrants were flown out.\nCoreCivic runs it."
assert sentence_with(txt, "csi aviation", "ICE") == "ICE paid CSI Aviation $5 million."
got = relations({"paid": [{"head": "ICE", "tail": "CSI Aviation"}, {"head": "ICE", "tail": "CSI Aviation"}],
                 "deported to": [("migrants", "Mexico")],                   # generic side: dropped
                 "owns": [{"head": {"text": "ICE"}, "tail": {"text": "CoreCivic"}}],  # no sentence names both: dropped
                 "sued": [("ICE", "ICE")]}, txt)                              # same entity twice: dropped
assert [(r["actor"], r["action"], r["target"]) for r in got] == [("ICE", "paid", "CSI Aviation")], got
assert got[0]["quote"] == "ICE paid CSI Aviation $5 million."
print("ok")

from push import curate
rows = [["article_id", "label", "text", "norm", "score", "context"],
        ["a", "armed group", "CoreCivic", "corecivic", "0.6", ""],
        ["a", "company", "CSI", "csi", "0.6", ""],
        ["a", "person", "Ana Reyes", "ana reyes", "0.9", ""]]
out = curate(rows)
assert out[0][-2:] == ["entity", "type"]
assert out[1][-2:] == ["CoreCivic", "company"]
assert out[2][-2:] == ["CSI Aviation", "airline"]
assert out[3][-2:] == ["Ana Reyes", "person"]
print("curate ok")

from pipeline import clean, domain
assert domain("https://www.latimes.com/x") == "latimes.com"
boiler = {"site.com": {"Sign up for our newsletter", "© 2026 Site"}}
body = "Para one about GEO Group.\nSign up for our newsletter\nPara two.\n© 2026 Site"
text, removed = clean(body, "https://site.com/a", boiler)
assert removed == 2 and "newsletter" not in text and "GEO Group" in text, (text, removed)
# a duplicate story (most lines "repeated") is left whole
dup = {"site.com": {"Line one of the story.", "Line two of the story.", "Line three."}}
text, removed = clean("Line one of the story.\nLine two of the story.\nLine three.\nByline", "https://site.com/b", dup)
assert removed == 0 and text.startswith("Line one")
assert clean("Anything", "https://other.org/x", boiler) == ("Anything", 0)
print("clean ok")

import base64, json as _json
from bridge import decode_code, pending_ids, source_rows
code = base64.urlsafe_b64encode(_json.dumps({"url": "https://x/exec", "token": "t?k"}).encode()).decode()
assert decode_code(code) == ("https://x/exec", "t?k")
assert decode_code(code.rstrip("=")) == ("https://x/exec", "t?k")  # padding restored
rows = source_rows([
    {"id": "b1", "canary_item_id": "c1", "url": "https://a", "title": "T", "snippet": "S", "project": "P",
     "saved_at": "2026-01-01", "saved_by": "ana", "source_type": "rss", "published_at": "2026-01-02",
     "language": "en", "tags": ["x", "y"]},
    {"id": "b2", "url": "https://b", "added_at": "2026-02-01"},
    {"id": "b3", "url": ""}])
assert len(rows) == 2 and rows[0]["l"] == "c1" and rows[0]["bridge_id"] == "b1" and rows[0]["tags"] == "x; y"
assert rows[0]["datetime_utc"] == "2026-01-02" and rows[0]["project_id"] == "P"
assert rows[1]["l"] == "b2" and rows[1]["saved_at"] == "2026-02-01" and rows[1]["tags"] == ""
assert pending_ids({"c1", "b2", "zz"}, {"b2"}, {"c1": "b1", "b2": "b2"}) == [("c1", "b1")]  # zz has no bridge id
print("bridge ok")

import tempfile
from pathlib import Path
from bridge import cache_texts
from run import explorer_url
with tempfile.TemporaryDirectory() as d:
    d = Path(d) / "texts"
    d.mkdir()
    (d / "c2.snippet.txt").write_text("old")
    assert cache_texts([("c1", "Body"), ("c2", "new"), ("c3", "")], d) == 1
    assert (d / "c1.article.txt").read_text() == "Body" and not (d / "c2.article.txt").exists() and not (d / "c3.article.txt").exists()
    assert cache_texts([("c1", "again")], d) == 0 and (d / "c1.article.txt").read_text() == "Body"  # cached: untouched
assert explorer_url("ana/team-news") == "https://ana.github.io/team-news/" and explorer_url("") == ""
print("texts ok")

# llm.py: an OpenAI-compatible endpoint (stub server) gets the schema and the key, and thinking/code fences are stripped
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
import llm
seen = {}
class Stub(BaseHTTPRequestHandler):
    def do_POST(self):
        seen.update(path=self.path, auth=self.headers["Authorization"], body=_json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        reply = _json.dumps({"choices": [{"finish_reason": "stop", "message": {"content": '<think>hm</think>```json\n{"a": 1}\n```'}}]}).encode()
        self.send_response(200); self.send_header("Content-Length", str(len(reply))); self.end_headers(); self.wfile.write(reply)
    def log_message(self, *a): pass
server = HTTPServer(("127.0.0.1", 0), Stub)
threading.Thread(target=server.serve_forever, daemon=True).start()
got = llm.openai_complete(f"http://127.0.0.1:{server.server_port}/v1", "k", "m", "sys", "usr", {"type": "object"})
server.shutdown()
assert got == {"a": 1} and seen["path"] == "/v1/chat/completions" and seen["auth"] == "Bearer k"
assert seen["body"]["model"] == "m" and seen["body"]["response_format"]["json_schema"]["schema"] == {"type": "object"}
assert [m["role"] for m in seen["body"]["messages"]] == ["system", "user"] and "max_tokens" not in seen["body"]
assert llm.model("claude-x") == "claude-x"  # no OPENAI_BASE_URL: the Claude default stands
print("llm ok")
