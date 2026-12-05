/**
 * Lets waiting requests run before the caller goes on.
 *
 * The SQLite driver answers synchronously, so a chain of awaited queries is
 * one uninterrupted block: every await resumes at once and no other request
 * is served until the chain ends. A pause between the batches of a long read
 * turns one long stall into many short ones.
 */
export const yieldToEventLoop = (): Promise<void> =>
  new Promise((resolve) => setImmediate(resolve));
