import { join } from "node:path";

export const root = join(import.meta.dirname, "../..");
export const m0 = (...parts: string[]): string => join(root, ...parts);
