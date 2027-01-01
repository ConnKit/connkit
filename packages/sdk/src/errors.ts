import { ERRORS, isErrorCode, type ErrorCode as RelayCode } from "@connkit/protocol";

const LOCAL = {
  DISCONNECTED: { retryable: true, message: "The connection was lost. Try again shortly." },
  UNREACHABLE: { retryable: true, message: "The relay cannot be reached. Check the network and try again." },
  INCOMPATIBLE: { retryable: false, message: "The saved state does not fit this version of the page." },
  NOT_RESTORED: { retryable: false, message: "Restore the saved state first, or restart on purpose." },
  INVALID_DATA: { retryable: false, message: "A message had an unexpected format." },
} as const;

export type ErrorCode = RelayCode | keyof typeof LOCAL;
/** Replacement text by code, for translation. Codes that are left out keep the English default. */
export type Messages = Partial<Record<ErrorCode, string>>;

/** `retryable` is the relay's word, which holds even for a code this version does not know. */
export type ErrorDetails = ErrorOptions & { event?: string; retryable?: boolean };

export class ConnKitError extends Error {
  override readonly name = "ConnKitError";
  readonly code: ErrorCode;
  /** Whether trying the same thing again later can work. */
  readonly retryable: boolean;
  /** The application event involved, when there is one. */
  readonly event?: string;

  constructor(code: ErrorCode, messages: Messages = {}, options: ErrorDetails = {}) {
    const known = isErrorCode(code) ? ERRORS[code] : LOCAL[code];
    super(messages[code] ?? known.message, options.cause === undefined ? undefined : { cause: options.cause });
    this.code = code;
    this.retryable = options.retryable ?? known.retryable;
    if (options.event !== undefined) this.event = options.event;
  }
}

/** What an error says beyond its code, to report the same once more. */
export const detailsOf = ({ retryable, cause }: ConnKitError): ErrorDetails => ({ retryable, cause });
