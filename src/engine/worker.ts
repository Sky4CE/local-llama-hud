/* The way in: normally a worker. Where a browser allows none, the page runs the same code itself. */
import type { FromEngine, ToEngine } from "../shared/protocol.ts";
import { env } from "./env.ts";
import { inside, receive } from "./main.ts";

interface Port { send: (m: FromEngine) => void; receive?: (m: ToEngine) => void }
const scope = globalThis as unknown as { enginePort?: Port; engine: typeof inside; onmessage: ((e: MessageEvent<ToEngine>) => void) | null; postMessage: (m: FromEngine, o: { transfer: Transferable[] }) => void };
if (scope.enginePort) {
  const port = scope.enginePort;
  env.send = (m) => { queueMicrotask(() => port.send(m)); };
  port.receive = receive;
} else {
  env.send = (m, transfer = []) => scope.postMessage(m, { transfer });
  scope.onmessage = (e) => receive(e.data);
}
scope.engine = inside;
