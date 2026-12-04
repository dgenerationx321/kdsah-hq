import { createPathServer } from "./serve.js";
import type { PathRequest } from "./protocol.js";

/**
 * The A\* worker entry (bundled by the UI as a module worker, §1.16). It holds no state but the grid and
 * answers every query by id.
 */
interface WorkerScope {
  addEventListener(type: "message", listener: (event: { data: PathRequest }) => void): void;
  postMessage(message: unknown): void;
}

const scope = globalThis as unknown as WorkerScope;
const serve = createPathServer();
scope.addEventListener("message", (event) => {
  const answer = serve(event.data);
  if (answer !== undefined) scope.postMessage(answer);
});
