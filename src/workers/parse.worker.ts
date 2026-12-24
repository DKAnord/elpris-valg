/**
 * Web Worker that runs consumption file parsing off the main thread so large
 * 3-year 15-minute exports (~105k rows) never freeze mobile browsers.
 */

import type { ColumnMapping, ParseResult, PriceArea } from "../types/domain";
import { applyColumnMapping, parseConsumptionBytes, type ParseOptions } from "../lib/parsers/csv-xlsx";

export type ParseWorkerRequest =
  | {
      kind: "parse";
      id: number;
      bytes: ArrayBuffer;
      filename: string;
      priceArea: PriceArea;
      options?: ParseOptions;
    }
  | {
      kind: "mapping";
      id: number;
      bytes: ArrayBuffer;
      filename: string;
      delimiter: string;
      mapping: ColumnMapping;
      priceArea: PriceArea;
      meteringPointId?: string;
    };

export type ParseWorkerResponse =
  | { id: number; ok: true; result: ParseResult }
  | { id: number; ok: false; error: string };

interface WorkerSelf {
  onmessage: ((event: MessageEvent<ParseWorkerRequest>) => void) | null;
  postMessage: (message: ParseWorkerResponse) => void;
}

const scope = self as unknown as WorkerSelf;

scope.onmessage = (event: MessageEvent<ParseWorkerRequest>) => {
  const req = event.data;
  if (!req || typeof req !== "object" || typeof req.id !== "number") return;
  try {
    if (!(req.bytes instanceof ArrayBuffer)) {
      throw new Error("Ugyldig filbuffer sendt til baggrundstråden.");
    }
    const bytes = new Uint8Array(req.bytes);
    const result =
      req.kind === "parse"
        ? parseConsumptionBytes(bytes, req.filename, req.priceArea, req.options)
        : applyColumnMapping({
            bytes,
            filename: req.filename,
            delimiter: req.delimiter,
            mapping: req.mapping,
            priceArea: req.priceArea,
            meteringPointId: req.meteringPointId,
          });
    scope.postMessage({ id: req.id, ok: true, result });
  } catch (err: unknown) {
    scope.postMessage({
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : "Ukendt fejl under indlæsning af filen.",
    });
  }
};
