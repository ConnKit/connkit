export type Unsubscribe = () => void;

/** Subscriptions by key. Each call is independent, even for a function that is already subscribed. */
export class Emitter {
  readonly #listeners = new Map<string, Set<{ call: (...args: any[]) => void }>>();

  on(key: string, call: (...args: any[]) => void): Unsubscribe {
    const entry = { call };
    let entries = this.#listeners.get(key);
    if (!entries) this.#listeners.set(key, (entries = new Set()));
    entries.add(entry);
    return () => void entries.delete(entry);
  }

  /** Listeners added during a dispatch wait for the next one. Listeners removed during it are not called. */
  emit(key: string, ...args: unknown[]): void {
    const entries = this.#listeners.get(key);
    if (!entries) return;
    for (const entry of [...entries]) {
      if (!entries.has(entry)) continue;
      try {
        entry.call(...args);
      } catch (error) {
        // Surfaces as an uncaught error without stopping other listeners.
        queueMicrotask(() => { throw error; });
      }
    }
  }

  clear(): void {
    for (const entries of this.#listeners.values()) entries.clear();
    this.#listeners.clear();
  }
}
