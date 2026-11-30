---
"@kdsah-hq/daemon": minor
---

Add agent tokens (hash only), the hook receiver (`POST /hooks/:agentId/:event`) and a stateless Team MCP
server (`POST /mcp`) with get_my_task, set_my_status, write_handoff and check_inbox behind one ACL
table. Identity always comes from the agent's own token.
