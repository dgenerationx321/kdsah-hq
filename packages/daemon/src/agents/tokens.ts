import { randomToken, sha256Hex } from "../crypto.js";

/**
 * A new agent token (§1.6): 32 random bytes. The agent gets the token in its own workspace config;
 * HQ keeps only the SHA-256 hash, so a leaked database cannot be used to act as an agent.
 */
export const mintAgentToken = (): { token: string; tokenHash: string } => {
  const token = randomToken();
  return { token, tokenHash: sha256Hex(token) };
};
