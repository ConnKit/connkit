/** Random hexadecimal. Unlike `crypto.randomUUID`, this also works on a LAN page served over plain HTTP. */
export const nonce = (bytes: number): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) => byte.toString(16).padStart(2, "0")).join("");
