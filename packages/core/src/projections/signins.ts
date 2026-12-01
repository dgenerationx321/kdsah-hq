import type {
  AccountKind,
  AgentRow,
  AgentsState,
  Projection,
  SigninRow,
  SigninsState,
  StoredEvent,
} from "@kdsah-hq/shared";

export type { SigninRow, SigninsState } from "@kdsah-hq/shared";

/** The latest sign-in step per agent (§1.6): needed → started → done, or failed (then again). */
export const signinsProjection: Projection<SigninsState> = {
  name: "signins",
  snapshotEvery: 500,
  apply(state, e: StoredEvent) {
    if (e.type !== "account.signin") return state;
    return {
      ...state,
      [e.agentId]: {
        agentId: e.agentId,
        accountId: e.accountId,
        status: e.status,
        ...(e.detail === undefined ? {} : { detail: e.detail }),
        at: e.at,
      },
    };
  },
};

/** Account kinds whose login lives in the agent's own CLI, so each agent signs in once (§1.6). */
const CLI_LOGIN: readonly AccountKind[] = ["subscription", "oauth"];

export interface SigninQueueItem {
  agentId: string;
  name: string;
  cli: AgentRow["cli"];
  accountId: string;
  status: SigninRow["status"];
  detail?: string;
}

/**
 * The "Sign in agents" queue (§1.6): every active agent whose account is a CLI login (Claude
 * subscription, ChatGPT sign-in) and that has not finished signing in, in hiring order. API-key
 * accounts never appear: their key is stored once and reused.
 */
export const signinQueue = (
  agents: AgentsState,
  signins: SigninsState,
  accountKinds: Readonly<Record<string, AccountKind>>,
): SigninQueueItem[] =>
  Object.values(agents)
    .filter((a) => a.status !== "stopped" && a.accountId !== undefined)
    .filter((a) => CLI_LOGIN.includes(accountKinds[a.accountId ?? ""] ?? "api_key"))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .flatMap((a): SigninQueueItem[] => {
      // A step recorded for another account (the agent was moved) does not count.
      const found = signins[a.id];
      const row = found?.accountId === a.accountId ? found : undefined;
      const status = row?.status ?? "needed";
      if (status === "done") return [];
      return [
        {
          agentId: a.id,
          name: a.name,
          cli: a.cli,
          accountId: a.accountId ?? "",
          status,
          ...(row?.detail === undefined ? {} : { detail: row.detail }),
        },
      ];
    });
