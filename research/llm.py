"""The one place every stage calls a model: system + user text in, JSON matching a schema out.

Anthropic by default (ANTHROPIC_API_KEY). Set OPENAI_BASE_URL to use any OpenAI-compatible endpoint instead
(OpenAI, OpenRouter, Together, Groq, vLLM, Ollama, LM Studio, ...):

    OPENAI_BASE_URL   e.g. https://api.openai.com/v1 or http://localhost:1234/v1 (the address before /chat/completions)
    OPENAI_API_KEY    sent as a Bearer token; leave unset for local servers
    LLM_MODEL         the model id at that endpoint (required)
    LLM_REVIEW_MODEL  optional stronger model for the merge review in llm_merge.py (default: LLM_MODEL)
"""
import json, os, re, sys, time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

BASE = os.environ.get("OPENAI_BASE_URL", "").strip().rstrip("/")
OPENAI = bool(BASE)
_client = None


def model(default, env="LLM_MODEL"):
    """The model a stage should use: its Claude default, or the configured one on an OpenAI-compatible endpoint."""
    if not OPENAI:
        return default
    name = os.environ.get(env, "").strip() or os.environ.get("LLM_MODEL", "").strip()
    if not name:
        sys.exit("OPENAI_BASE_URL is set, so LLM_MODEL must name the model to use at that endpoint")
    return name


def parse(content):
    """JSON from a chat reply; reasoning models may prefix their thinking, some servers wrap the JSON in a code fence."""
    text = re.sub(r"(?s)^.*</think>", "", content or "").strip()
    return json.loads(re.sub(r"^```(?:json)?\s*|\s*```$", "", text))


def openai_complete(base, key, model, system, user, schema, temperature=None, timeout=600):
    # ponytail: needs an endpoint that honours response_format json_schema (OpenAI, OpenRouter, vLLM, Ollama, LM Studio do).
    # No max_tokens or temperature by default: newer OpenAI models reject both spellings older servers expect.
    body = {"model": model, "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
            "response_format": {"type": "json_schema", "json_schema": {"name": "result", "strict": True, "schema": schema}}}
    if temperature is not None:
        body["temperature"] = temperature
    headers = {"Content-Type": "application/json", **({"Authorization": f"Bearer {key}"} if key else {})}
    for attempt in range(4):
        try:
            with urlopen(Request(f"{base}/chat/completions", json.dumps(body).encode(), headers), timeout=timeout) as f:
                choice = json.load(f)["choices"][0]
            break
        except HTTPError as e:
            if e.code not in (408, 409, 429) and e.code < 500 or attempt == 3:
                raise RuntimeError(f"HTTP {e.code} from {base}: {e.read().decode('utf-8', 'replace')[:300]}") from None
        except URLError as e:
            if attempt == 3:
                raise RuntimeError(f"{base} did not answer: {e.reason}") from None
        time.sleep(5 * 2 ** attempt)
    if choice.get("finish_reason") not in (None, "stop"):
        raise RuntimeError(f"finish_reason={choice['finish_reason']}")
    return parse(choice["message"]["content"])


def anthropic_params(model, system, user, schema, max_tokens=16000, effort=None):
    """Shared by live calls and Batch API requests."""
    config = {"format": {"type": "json_schema", "schema": schema}, **({"effort": effort} if effort else {})}
    return dict(model=model, max_tokens=max_tokens, system=system, messages=[{"role": "user", "content": user}], output_config=config)


def anthropic_parse(message):
    if message.stop_reason != "end_turn":
        raise RuntimeError(f"stop_reason={message.stop_reason}")
    return json.loads(next(b.text for b in message.content if b.type == "text"))


def anthropic_client():
    global _client
    if _client is None:
        import anthropic
        _client = anthropic.Anthropic()
    return _client


def complete(model, system, user, schema, max_tokens=16000, effort=None):
    if OPENAI:
        return openai_complete(BASE, os.environ.get("OPENAI_API_KEY", "").strip(), model, system, user, schema)
    return anthropic_parse(anthropic_client().messages.create(**anthropic_params(model, system, user, schema, max_tokens, effort)))
