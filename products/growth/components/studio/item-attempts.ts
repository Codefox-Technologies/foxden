/**
 * One request id per item. An id is kept only while its last ask's outcome is unknown, so the same ask
 * again finds what the first made and is not billed twice; it is renewed after any definite answer, on
 * Discard and when what is asked changes, so a new ask is never answered from the last one.
 */
export class ItemAttempts {
  private readonly ids = new Map<string, string>();
  constructor(private readonly make: () => string = () => crypto.randomUUID()) {}

  for(key: string): string {
    let id = this.ids.get(key);
    if (!id) {
      id = this.make();
      this.ids.set(key, id);
    }
    return id;
  }

  /** Its id goes unless the outcome is unknown (the action said to keep it, or it threw). */
  answered(key: string, outcomeUnknown: boolean): void {
    if (!outcomeUnknown) this.ids.delete(key);
  }

  /** `key`'s draft was discarded: the next ask is new. */
  renew(key: string): void {
    this.ids.delete(key);
  }

  /** What every item asks changed (the brief, the material): every next ask is new. */
  renewAll(): void {
    this.ids.clear();
  }
}
