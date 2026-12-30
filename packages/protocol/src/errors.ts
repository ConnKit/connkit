/** Every code the relay can send. Adding one is compatible: clients treat unknown codes as not retryable. */
export const ERRORS = {
  MALFORMED: { retryable: false, message: "The message was not understood." },
  VERSION_UNSUPPORTED: { retryable: false, message: "This page is out of date. Reload it." },
  UNKNOWN_OP: { retryable: false, message: "The relay does not support this operation." },
  TOO_LARGE: { retryable: false, message: "The message is too large." },
  FORBIDDEN: { retryable: false, message: "This is not allowed." },
  NOT_FOUND: { retryable: false, message: "Nothing was found with that code or ID." },
  HOST_AWAY: { retryable: true, message: "The host is not connected right now. Try again shortly." },
  INVALID_CREDENTIAL: { retryable: false, message: "This connection is no longer valid. Join again." },
  REPLACED: { retryable: false, message: "This room was opened again somewhere else, so this page was disconnected." },
  MEMBER_AWAY: { retryable: true, message: "That player is not connected right now." },
  STALE_CLOCK: { retryable: false, message: "The relay's clock was reset. Start again." },
  EXPIRED: { retryable: false, message: "This room has expired." },
  CLOSED: { retryable: false, message: "This room has ended." },
  KICKED: { retryable: false, message: "The host removed you from the room." },
  FULL: { retryable: true, message: "There is no space left. Try again later." },
  RATE_LIMITED: { retryable: true, message: "Too many messages. Slow down and try again." },
  INTERNAL: { retryable: true, message: "Something went wrong on the relay." },
} as const satisfies Record<string, { retryable: boolean; message: string }>;

export type ErrorCode = keyof typeof ERRORS;
export const isErrorCode = (x: unknown): x is ErrorCode => typeof x === "string" && Object.hasOwn(ERRORS, x);
