import { ERRORS, isErrorCode, type ErrorCode as RelayCode } from "@connkit/protocol";

const LOCAL = {
  DISCONNECTED: { retryable: true, message: "The connection was lost. Try again shortly." },
  UNREACHABLE: { retryable: true, message: "The relay cannot be reached. Check the network and try again." },
  INVALID_DATA: { retryable: false, message: "A message had an unexpected format." },
} as const;

export type ErrorCode = RelayCode | keyof typeof LOCAL;
/** Replacement text by code, for translation. Codes that are left out keep the English default. */
export type Messages = Partial<Record<ErrorCode, string>>;

export class ConnKitError extends Error {
  override readonly name = "ConnKitError";
  readonly code: ErrorCode;
  /** Whether trying the same thing again later can work. */
  readonly retryable: boolean;
  /** The application event involved, when there is one. */
  readonly event?: string;

  constructor(code: ErrorCode, messages: Messages = {}, options: ErrorOptions & { event?: string } = {}) {
    const known = isErrorCode(code) ? ERRORS[code] : LOCAL[code];
    super(messages[code] ?? known.message, options.cause === undefined ? undefined : { cause: options.cause });
    this.code = code;
    this.retryable = known.retryable;
    if (options.event !== undefined) this.event = options.event;
  }
}
