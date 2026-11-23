import type { WorkerRequest, WorkerResponse } from "../../core/worker/protocol";

/**
 * `Omit` over a union does not distribute: it collapses `WorkerRequest` to
 * just its common keys (`{ type }`), dropping every request's payload. This
 * distributive form strips `id` from each member while preserving the
 * discriminated union, so callers can build a fully-typed request without an
 * `id` (which the client fills in).
 */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never;

/** A `WorkerRequest` with its correlation `id` stripped (union preserved). */
export type SimRequest = DistributiveOmit<WorkerRequest, "id">;

/**
 * The seam the store talks to: one request in, one response out (async).
 * The `id` correlation field is added by the client, not the caller.
 */
export interface SimClient {
  request(req: SimRequest): Promise<WorkerResponse>;
}

/**
 * Adapt a synchronous `handle(req): WorkerResponse` (e.g. `SimHost.handle`)
 * into a `SimClient`. The handle runs immediately; its reply is delivered as
 * a promise. Tests inject a real `SimHost` here.
 */
export function createWorkerClient(
  handle: (req: WorkerRequest) => WorkerResponse,
): SimClient {
  let nextId = 1;
  return {
    request(req) {
      const id = nextId++;
      return Promise.resolve(handle({ ...req, id } as WorkerRequest));
    },
  };
}

/**
 * The real Worker-backed client. The Worker is spawned lazily on the first
 * request (so constructing this client has no side effects and is safe to do
 * in a non-browser context). Each request carries a numeric `id` and resolves
 * when the Worker echoes a response with a matching `id`.
 */
export function createWorkerBackedClient(): SimClient {
  let worker: Worker | null = null;
  let nextId = 1;
  const pending = new Map<number, (res: WorkerResponse) => void>();

  function ensureWorker(): Worker {
    if (worker) return worker;
    worker = new Worker(
      new URL("../../core/worker/sim.worker.ts", import.meta.url),
      { type: "module" },
    );
    worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      const res = e.data;
      const resolve = pending.get(res.id);
      if (resolve) {
        pending.delete(res.id);
        resolve(res);
      }
    };
    return worker;
  }

  return {
    request(req) {
      const id = nextId++;
      return new Promise<WorkerResponse>((resolve) => {
        pending.set(id, resolve);
        ensureWorker().postMessage({ ...req, id } as WorkerRequest);
      });
    },
  };
}
