/**
 * Async wrapper that runs file parsing in a dedicated Web Worker when available.
 *
 * Only falls back to synchronous main-thread parsing when Web Workers are genuinely
 * unavailable (`WorkerUnavailableError`). Runtime crashes, timeouts, or bad-file errors
 * inside the Worker are NEVER re-run on the main UI thread.
 */

import type { ColumnMapping, ParseResult, PriceArea } from "../../types/domain";
import type { ParseWorkerRequest, ParseWorkerResponse } from "../../workers/parse.worker";
import { applyColumnMapping, parseConsumptionBytes, type ParseOptions } from "./csv-xlsx";

const DEFAULT_PARSE_TIMEOUT_MS = 30_000;

export class WorkerUnavailableError extends Error {
  constructor(message = "Web Worker er ikke tilgængelig i denne browser.") {
    super(message);
    this.name = "WorkerUnavailableError";
  }
}

export interface AsyncParseControls {
  signal?: AbortSignal;
  timeoutMs?: number;
}

type PendingEntry = {
  resolve: (result: ParseResult) => void;
  reject: (err: Error) => void;
  timeoutId: ReturnType<typeof setTimeout>;
  cleanupAbort?: () => void;
};

let sharedWorker: Worker | null = null;
let workerInitFailed = false;
let nextRequestId = 1;
const pending = new Map<number, PendingEntry>();

function clearPendingEntry(id: number): PendingEntry | undefined {
  const entry = pending.get(id);
  if (!entry) return undefined;
  pending.delete(id);
  clearTimeout(entry.timeoutId);
  entry.cleanupAbort?.();
  return entry;
}

function resetWorkerAndFailPending(err: Error): void {
  const old = sharedWorker;
  sharedWorker = null;
  old?.terminate();
  const entries = Array.from(pending.values());
  pending.clear();
  for (const entry of entries) {
    clearTimeout(entry.timeoutId);
    entry.cleanupAbort?.();
    entry.reject(err);
  }
}

function createAbortError(): Error {
  const err = new Error("Filindlæsningen blev annulleret.");
  err.name = "AbortError";
  return err;
}

function getWorker(): Worker {
  if (workerInitFailed || typeof Worker === "undefined") {
    throw new WorkerUnavailableError();
  }
  if (!sharedWorker) {
    try {
      const worker = new Worker(new URL("../../workers/parse.worker.ts", import.meta.url), {
        type: "module",
      });
      worker.onmessage = (event: MessageEvent<ParseWorkerResponse>) => {
        const msg = event.data;
        if (!msg || typeof msg !== "object" || typeof msg.id !== "number" || typeof msg.ok !== "boolean") {
          return;
        }
        const entry = clearPendingEntry(msg.id);
        if (!entry) return;
        if (msg.ok) {
          entry.resolve(msg.result);
        } else {
          entry.reject(new Error(typeof msg.error === "string" ? msg.error : "Ukendt fejl under indlæsning af filen."));
        }
      };
      worker.onmessageerror = () => {
        resetWorkerAndFailPending(new Error("Kunne ikke læse svaret fra baggrundstråden."));
      };
      worker.onerror = () => {
        // Do NOT permanently latch workerInitFailed on a runtime/bad-file crash:
        // drop this Worker so the next upload starts cleanly on a fresh Worker.
        resetWorkerAndFailPending(new Error("Baggrundstråden stødte på en fejl under indlæsning af filen."));
      };
      sharedWorker = worker;
    } catch {
      workerInitFailed = true;
      throw new WorkerUnavailableError();
    }
  }
  return sharedWorker;
}

function runOnWorker(
  req: ParseWorkerRequest,
  transfer: Transferable[],
  controls?: AsyncParseControls,
): Promise<ParseResult> {
  if (controls?.signal?.aborted) {
    return Promise.reject(createAbortError());
  }

  const worker = getWorker();
  const timeoutMs = controls?.timeoutMs ?? DEFAULT_PARSE_TIMEOUT_MS;

  return new Promise<ParseResult>((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      if (!pending.has(req.id)) return;
      resetWorkerAndFailPending(
        new Error("Filindlæsningen tog for lang tid og blev afbrudt. Prøv eventuelt med en mindre fil."),
      );
    }, timeoutMs);

    let cleanupAbort: (() => void) | undefined;
    if (controls?.signal) {
      const signal = controls.signal;
      const onAbort = () => {
        const entry = clearPendingEntry(req.id);
        if (!entry) return;
        entry.reject(createAbortError());
        if (pending.size === 0 && sharedWorker) {
          const old = sharedWorker;
          sharedWorker = null;
          old.terminate();
        }
      };
      signal.addEventListener("abort", onAbort, { once: true });
      cleanupAbort = () => signal.removeEventListener("abort", onAbort);
    }

    pending.set(req.id, { resolve, reject, timeoutId, cleanupAbort });

    try {
      worker.postMessage(req, transfer);
    } catch (err) {
      clearPendingEntry(req.id);
      reject(err instanceof Error ? err : new Error("Kunne ikke sende fil til baggrundstråd."));
    }
  });
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/** Parses raw uploaded bytes off the main thread (falls back ONLY when Worker is unavailable). */
export async function parseConsumptionBytesAsync(
  bytes: Uint8Array,
  filename: string,
  priceArea: PriceArea,
  options?: ParseOptions,
  controls?: AsyncParseControls,
): Promise<ParseResult> {
  if (controls?.signal?.aborted) {
    throw createAbortError();
  }
  const buffer = toArrayBuffer(bytes);
  try {
    return await runOnWorker(
      {
        kind: "parse",
        id: nextRequestId++,
        bytes: buffer,
        filename,
        priceArea,
        options,
      },
      [buffer],
      controls,
    );
  } catch (err) {
    if (err instanceof WorkerUnavailableError) {
      return parseConsumptionBytes(bytes, filename, priceArea, options);
    }
    throw err;
  }
}

/** Re-parses raw bytes with a user-confirmed column mapping off the main thread. */
export async function applyColumnMappingAsync(params: {
  bytes: Uint8Array;
  filename: string;
  delimiter: string;
  mapping: ColumnMapping;
  priceArea: PriceArea;
  meteringPointId?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<ParseResult> {
  if (params.signal?.aborted) {
    throw createAbortError();
  }
  const buffer = toArrayBuffer(params.bytes);
  try {
    return await runOnWorker(
      {
        kind: "mapping",
        id: nextRequestId++,
        bytes: buffer,
        filename: params.filename,
        delimiter: params.delimiter,
        mapping: params.mapping,
        priceArea: params.priceArea,
        meteringPointId: params.meteringPointId,
      },
      [buffer],
      { signal: params.signal, timeoutMs: params.timeoutMs },
    );
  } catch (err) {
    if (err instanceof WorkerUnavailableError) {
      return applyColumnMapping(params);
    }
    throw err;
  }
}
