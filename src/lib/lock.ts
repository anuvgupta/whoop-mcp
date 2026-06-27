/**
 * A minimal async mutex. Serializes execution of critical sections so that, for
 * example, only one WHOOP token refresh can be in flight at a time.
 *
 * This is the lynchpin of correct rotating-refresh-token handling (see
 * docs in src/whoop/tokens.ts): the read-decide-refresh-write sequence must run
 * exclusively, otherwise two callers race and one ends up holding an
 * already-rotated (invalid) refresh token.
 */
export class Mutex {
  private queue: Promise<void> = Promise.resolve();

  /**
   * Run `fn` exclusively. Calls are serialized in FIFO order; the returned
   * promise resolves/rejects with the result of `fn`. A rejection in one caller
   * does not break the chain for subsequent callers.
   */
  runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    // Keep the chain alive regardless of whether `fn` resolved or rejected.
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}
