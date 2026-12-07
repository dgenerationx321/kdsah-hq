"""The hook bridge for a sandbox without Node (ADR 0069): the same contract as dist/bridge/hook-bridge.js.

`python3 hook-bridge.py <hqUrl> <agentId> <token file> <Hook>` reads the CLI's hook JSON on stdin, sends it
to HQ with the agent's own token, and prints HQ's decision for the CLI.

- HQ's address and the agent id are arguments (from the CLI's settings), so an agent cannot redirect its own
  guard by editing a file; the token file can only cause refusals.
- HQ unreachable or refusing: PreToolUse is denied (fail closed); other hooks pass silently. If this process
  itself fails, the hook command turns that into exit 2 for PreToolUse.
- SessionStart: HQ's role file and a resume prompt (HQ_RESUME_PROMPT, or HQ_RESUME_PROMPT_B64) are added
  as context.
- The sandbox's proxy settings (HTTP_PROXY, NO_PROXY) are honoured: in an sbx VM HQ is reached through
  the sandbox's proxy.

Standard library only: it runs twice per tool call.
"""

import base64
import json
import os
import re
import sys
import threading
import urllib.error
import urllib.request

ROLE_FILE = ".kdsah-hq-role.md"
TIMEOUT_S = 30
AGENT_ID = re.compile(r"^[a-z][a-z0-9-]{1,31}$")


def emit(value):
    # ASCII-escaped JSON: a lone surrogate in a tool input can never make encoding fail.
    sys.stdout.buffer.write((json.dumps(value, separators=(",", ":")) + "\n").encode("utf-8"))
    sys.stdout.flush()


def deny(reason):
    emit(
        {
            "hookSpecificOutput": {
                "hookEventName": "PreToolUse",
                "permissionDecision": "deny",
                "permissionDecisionReason": reason,
            }
        }
    )


def as_record(value):
    return value if isinstance(value, dict) else {}


def read_token(path):
    try:
        with open(path, encoding="utf-8") as handle:
            value = as_record(json.load(handle))
    except Exception:
        return None
    token = value.get("token")
    if value.get("version") == 1 and isinstance(token, str) and len(token) >= 20:
        return token
    return None


def read_stdin():
    try:
        return sys.stdin.buffer.read().decode("utf-8", errors="replace")
    except Exception:
        return ""


def session_context(token_file):
    parts = []
    role = os.path.join(os.path.dirname(token_file), "..", "..", ROLE_FILE)
    try:
        with open(role, encoding="utf-8", errors="replace") as handle:
            parts.append(handle.read())
    except OSError:
        pass
    resume = os.environ.get("HQ_RESUME_PROMPT")
    if resume is None:
        encoded = os.environ.get("HQ_RESUME_PROMPT_B64")
        if encoded is not None:
            # Lenient like Node's Buffer.from: bad padding never costs the agent its role.
            try:
                padded = encoded + "=" * (-len(encoded) % 4)
                resume = base64.b64decode(padded).decode("utf-8", errors="replace")
            except Exception:
                resume = None
    if resume:
        parts.append("## Where you left off\n\n" + resume)
    return "\n\n".join(parts) if parts else None


def with_session_context(decision, context):
    specific = as_record(decision.get("hookSpecificOutput"))
    earlier = specific.get("additionalContext")
    earlier = earlier + "\n\n" if isinstance(earlier, str) else ""
    merged = dict(specific)
    merged["hookEventName"] = "SessionStart"
    merged["additionalContext"] = earlier + context
    result = dict(decision)
    result["hookSpecificOutput"] = merged
    return result


def reject_constant(name):
    raise ValueError(name)


def parse_json(raw):
    try:
        # NaN and Infinity are not JSON (Node refuses them too).
        return json.loads(raw, parse_constant=reject_constant)
    except Exception:
        return None


def run():
    args = sys.argv[1:] + [""] * 4
    hq_url, agent_id, token_file, hook = args[0], args[1], args[2], args[3]
    raw = read_stdin()
    token = read_token(token_file)
    base = re.sub(r"/+$", "", hq_url)
    if (
        token is None
        or not AGENT_ID.fullmatch(agent_id)
        or not re.match(r"^https?://", base)
        or hook == ""
    ):
        if hook == "PreToolUse":
            deny("KDSah-HQ's hook settings are missing or damaged; restart the agent.")
        return
    payload = as_record(parse_json(raw if raw != "" else "{}"))
    payload.pop("tool_response", None)
    request = urllib.request.Request(
        base + "/hooks/" + agent_id + "/" + hook,
        data=json.dumps(payload, separators=(",", ":")).encode("utf-8"),
        headers={"authorization": "Bearer " + token, "content-type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_S) as response:
            status = response.status
            body = parse_json(response.read().decode("utf-8", errors="replace"))
    except urllib.error.HTTPError as error:
        if hook == "PreToolUse":
            try:
                message = as_record(parse_json(error.read().decode("utf-8"))).get("message")
            except Exception:
                message = None
            suffix = ": " + message if isinstance(message, str) else ""
            deny("KDSah-HQ refused the hook (" + str(error.code) + ")" + suffix)
        return
    except Exception:
        if hook == "PreToolUse":
            deny("KDSah-HQ cannot be reached, so no tool may run; wait for it to come back.")
        return
    if body is None:
        if hook == "PreToolUse":
            deny("KDSah-HQ refused the hook (" + str(status) + ")")
        return
    decision = as_record(body)
    if hook == "SessionStart":
        context = session_context(token_file)
        if context is not None:
            decision = with_session_context(decision, context)
    if decision:
        emit(decision)


def deadline():
    # A total deadline like Node's AbortSignal.timeout: urllib's timeout is per socket operation, and the
    # CLI kills a hook after 60 s and then runs the tool unguarded, so give up first, failing closed.
    if len(sys.argv) > 4 and sys.argv[4] == "PreToolUse":
        deny("KDSah-HQ cannot be reached, so no tool may run; wait for it to come back.")
    os._exit(0)


timer = threading.Timer(TIMEOUT_S, deadline)
timer.daemon = True
timer.start()
run()
