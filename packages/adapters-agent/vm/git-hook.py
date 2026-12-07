"""HQ's git hooks inside a sandbox without Node (ADR 0072).

`python3 -I git-hook.py <hqUrl> <agentId> <token file> <pre-push|pre-commit|commit-msg> [git's arguments]`

The checks themselves run on the host: this sends the hook's name, git's arguments, its standard input
and the few git variables a check reads to HQ, with the agent's own token. HQ runs its git hook runner in
this agent's clone (which is mounted from the host) and answers with the runner's exit code and message.
Anything that goes wrong here or on the way refuses: nothing is let through unchecked.

Standard library only. The sandbox's proxy settings are honoured (HQ is reached through them).
"""

import json
import os
import sys
import threading
import urllib.error
import urllib.request

TIMEOUT_S = 600
# The variables git sets for a hook that the checks read: the temporary index of `git commit -a` and
# the identity a commit is made with.
PASSED_ENV = (
    "GIT_INDEX_FILE",
    "GIT_AUTHOR_NAME",
    "GIT_AUTHOR_EMAIL",
    "GIT_AUTHOR_DATE",
    "GIT_COMMITTER_NAME",
    "GIT_COMMITTER_EMAIL",
    "GIT_COMMITTER_DATE",
)


def refuse(message):
    sys.stderr.write("KDSah-HQ: " + message + "\n")
    sys.stderr.flush()
    os._exit(1)


def read_token(path):
    try:
        with open(path, encoding="utf-8") as handle:
            value = json.load(handle)
    except Exception:
        return None
    if not isinstance(value, dict):
        return None
    token = value.get("token")
    if value.get("version") == 1 and isinstance(token, str) and len(token) >= 20:
        return token
    return None


def run():
    if len(sys.argv) < 5:
        refuse("HQ's git hook was run without its settings; restart the agent.")
    hq_url, agent_id, token_file, hook = sys.argv[1:5]
    args = sys.argv[5:]
    token = read_token(token_file)
    if token is None:
        refuse("HQ's git hook settings are missing or damaged; restart the agent.")
    stdin = ""
    if hook == "pre-push":
        try:
            stdin = sys.stdin.buffer.read().decode("utf-8", errors="replace")
        except Exception:
            refuse("Could not read what is being pushed; nothing was let through.")
    env = {name: os.environ[name] for name in PASSED_ENV if name in os.environ}
    body = json.dumps({"args": args, "stdin": stdin, "env": env}, separators=(",", ":"))
    request = urllib.request.Request(
        hq_url.rstrip("/") + "/git-hooks/" + agent_id + "/" + hook,
        data=body.encode("utf-8"),
        headers={"authorization": "Bearer " + token, "content-type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_S) as response:
            answer = json.loads(response.read().decode("utf-8", errors="replace"))
    except urllib.error.HTTPError as error:
        try:
            message = json.loads(error.read().decode("utf-8", errors="replace")).get("message")
        except Exception:
            message = None
        refuse(
            "HQ refused the check ("
            + str(error.code)
            + ")"
            + (": " + message if isinstance(message, str) else "")
            + "; nothing was let through."
        )
    except Exception:
        refuse("HQ cannot be reached to check this, so nothing was let through.")
    if not isinstance(answer, dict) or not isinstance(answer.get("code"), int):
        refuse("HQ's answer to the check was not understood; nothing was let through.")
    output = answer.get("stderr")
    if isinstance(output, str) and output != "":
        sys.stderr.write(output if output.endswith("\n") else output + "\n")
        sys.stderr.flush()
    os._exit(answer["code"])


def deadline():
    refuse("HQ took too long to check this; nothing was let through.")


timer = threading.Timer(TIMEOUT_S + 30, deadline)
timer.daemon = True
timer.start()
run()
