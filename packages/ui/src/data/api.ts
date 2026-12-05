import type {
  EventsPage,
  LimitsView,
  MessagesPage,
  ProjectListItem,
  ProjectSnapshot,
  SettingsView,
} from "@kdsah-hq/shared";

/** An API error as the screens show it: what went wrong and how to fix it (§2.8). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fix?: string,
    /** A registration conflict: the project that already has this repository (§1.4). */
    readonly existingId?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

const parseError = async (res: Response): Promise<ApiError> => {
  try {
    const body = (await res.json()) as {
      code?: unknown;
      message?: unknown;
      fix?: unknown;
      existingId?: unknown;
    };
    return new ApiError(
      res.status,
      typeof body.code === "string" ? body.code : "INTERNAL",
      typeof body.message === "string" ? body.message : res.statusText,
      typeof body.fix === "string" ? body.fix : undefined,
      typeof body.existingId === "string" ? body.existingId : undefined,
    );
  } catch {
    return new ApiError(res.status, "INTERNAL", res.statusText);
  }
};

export interface Api {
  get<T>(path: string): Promise<T>;
  send<T>(method: "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<T>;
  projects(): Promise<ProjectListItem[]>;
  snapshot(projectId: string): Promise<ProjectSnapshot>;
  events(projectId: string, before?: number, limit?: number): Promise<EventsPage>;
  messages(
    projectId: string,
    query?: { agent?: string; thread?: string; before?: number; limit?: number },
  ): Promise<MessagesPage>;
  settings(projectId: string): Promise<SettingsView>;
  limits(): Promise<LimitsView>;
}

/**
 * The daemon's HTTP API with this tab's token (§2.3). `onUnauthorized` runs on a 401: the token is no
 * longer valid (the daemon restarted).
 */
export const createApi = (token: string, onUnauthorized: () => void, base = ""): Api => {
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (res.status === 401) onUnauthorized();
    if (!res.ok) throw await parseError(res);
    return (await res.json()) as T;
  };
  const query = (params: Record<string, string | number | undefined>): string => {
    const entries = Object.entries(params).filter(
      (entry): entry is [string, string | number] => entry[1] !== undefined,
    );
    return entries.length === 0
      ? ""
      : `?${new URLSearchParams(entries.map(([k, v]) => [k, String(v)])).toString()}`;
  };
  const project = (id: string) => `/api/projects/${encodeURIComponent(id)}`;
  return {
    get: (path) => call("GET", path),
    send: (method, path, body) => call(method, path, body),
    projects: () => call("GET", "/api/projects"),
    snapshot: (id) => call("GET", `${project(id)}/snapshot`),
    events: (id, before, limit) => call("GET", `${project(id)}/events${query({ before, limit })}`),
    messages: (id, q = {}) => call("GET", `${project(id)}/messages${query(q)}`),
    settings: (id) => call("GET", `${project(id)}/settings`),
    limits: () => call("GET", "/api/limits"),
  };
};
