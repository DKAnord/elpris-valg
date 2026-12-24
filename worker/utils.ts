/** Shared runtime helpers for Cloudflare Worker API modules. */

const MAX_RETRY_AFTER_SECONDS = 300;
const MIN_RETRY_AFTER_SECONDS = 1;

export class ResponseTooLargeError extends Error {
  readonly maxBytes: number;

  constructor(maxBytes: number) {
    super(`Upstream response exceeded ${maxBytes} bytes`);
    this.name = "ResponseTooLargeError";
    this.maxBytes = maxBytes;
  }
}

export function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readString(obj: Record<string, unknown>, key: string): string | undefined {
  const val = obj[key];
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : undefined;
}

/** Accepts only credential-free `https:` URLs to prevent `javascript:`/`data:`/`http:` links. */
export function sanitizeHttpsUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") {
      return undefined;
    }
    if (parsed.username || parsed.password) {
      return undefined;
    }
    return parsed.href;
  } catch {
    return undefined;
  }
}

/** Normalizes a Strømligning fee object to DKK/month. Returns `null` for invalid amounts or unknown frequencies. */
export function normalizeFeeMonthly(fee: Record<string, unknown>): number | null {
  const amount = fee.amount;
  if (typeof amount !== "number" || !Number.isFinite(amount)) {
    return null;
  }
  const paymentsPerYear = fee.paymentsPerYear;
  if (typeof paymentsPerYear === "number" && Number.isFinite(paymentsPerYear) && paymentsPerYear > 0) {
    return (amount * paymentsPerYear) / 12;
  }
  switch (fee.frequency) {
    case undefined:
    case null:
    case "monthly":
      return amount;
    case "quarterly":
      return amount / 3;
    case "yearly":
      return amount / 12;
    case "daily":
      return (amount * 365) / 12;
    default:
      return null;
  }
}

export function isTimeoutError(err: unknown): boolean {
  return err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
}

export function clampRetryAfterSeconds(
  seconds: number | undefined,
  min = MIN_RETRY_AFTER_SECONDS,
  max = MAX_RETRY_AFTER_SECONDS,
): number | undefined {
  if (seconds === undefined || !Number.isFinite(seconds)) {
    return undefined;
  }
  return Math.min(max, Math.max(min, Math.ceil(seconds)));
}

/**
 * Streams a `Response` body up to `maxBytes`, cancelling immediately on excess,
 * then parses the UTF-8 payload as JSON.
 */
export async function readJsonWithByteLimit(response: Response, maxBytes: number): Promise<unknown> {
  const contentLength = response.headers.get("content-length");
  if (contentLength && /^\d+$/.test(contentLength.trim())) {
    const declared = Number.parseInt(contentLength.trim(), 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => {});
      throw new ResponseTooLargeError(maxBytes);
    }
  }

  if (!response.body) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      throw new ResponseTooLargeError(maxBytes);
    }
    return JSON.parse(text) as unknown;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!value || value.byteLength === 0) {
        continue;
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new ResponseTooLargeError(maxBytes);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  const text = new TextDecoder("utf-8", { fatal: true }).decode(combined);
  return JSON.parse(text) as unknown;
}
