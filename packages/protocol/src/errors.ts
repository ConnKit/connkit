/**
 * Every code the relay can send. Adding one is compatible, because a relay says with each whether it is retryable. What is
 * stated here holds only where it does not.
 */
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
  HOST_ACTIVE: { retryable: true, message: "The current host is still connected. Try again once it is gone." },
  STALE_HOST: { retryable: false, message: "Another device is hosting this room now." },
  CONFLICT: { retryable: false, message: "This was already saved with different content." },
  NOT_SAVED: { retryable: true, message: "The relay could not save this. Try again." },
  ALREADY_SUBMITTED: { retryable: false, message: "You have already answered." },
  COLLECTION_CLOSED: { retryable: false, message: "Answers are no longer accepted." },
  CODE_TAKEN: { retryable: false, message: "Another room is using this code." },
  LIMIT_REACHED: { retryable: false, message: "This application has used up its allowance." },
  STALE_CLOCK: { retryable: false, message: "The relay's clock was reset. Start again." },
  EXPIRED: { retryable: false, message: "This room has expired." },
  CLOSED: { retryable: false, message: "This room has ended." },
  KICKED: { retryable: false, message: "The host removed you from the room." },
  /** Of a room or another limit. Retryable because space can become free, which may take long. Entering a room therefore reports it at once instead of waiting. */
  FULL: { retryable: true, message: "There is no space left. Try again later." },
  /** The relay has no socket to promise just now. Before M5 this was FULL too. */
  BUSY: { retryable: true, message: "The relay is busy right now. Try again shortly." },
  RATE_LIMITED: { retryable: true, message: "Too many requests at once. Wait a moment and try again." },
  TOO_MANY_ROOMS: { retryable: true, message: "Too many rooms were opened from this network. End one of them, or try again in a few minutes." },
  INTERNAL: { retryable: true, message: "Something went wrong on the relay." },
} as const satisfies Record<string, { retryable: boolean; message: string }>;

export type ErrorCode = keyof typeof ERRORS;
export const isErrorCode = (x: unknown): x is ErrorCode => typeof x === "string" && Object.hasOwn(ERRORS, x);
