import { driverErrorOf } from "@codefox/shared/http/action.ts";

/** SQLSTATE 40P01: nothing of the transaction was kept. */
export const isDeadlock = (err: unknown): boolean => driverErrorOf(err)?.code === "40P01";

/** `run` must open its own transaction: inside a caller's, the caller's is the one aborted. */
export async function retryOnDeadlock<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (!isDeadlock(err)) throw err;
    return run();
  }
}
