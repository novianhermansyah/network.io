import { SimHost } from "./host";

const host = new SimHost();

// Thin Web Worker glue: one WorkerRequest in, one WorkerResponse out. No
// logic beyond routing the message to the host. References the worker's
// global `onmessage`/`postMessage` only.
onmessage = (e: MessageEvent): void => {
  postMessage(host.handle(e.data));
};
