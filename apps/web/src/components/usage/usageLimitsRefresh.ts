/**
 * fork: what the Usage page asks the server for. Opening Limits (`automatic`) may be answered from
 * the cache; only the refresh button forces agy to read again, which is the one place besides
 * "refresh all accounts" that starts it.
 */
export const usageLimitsRefreshInput = (automatic: boolean) =>
  ({ limitsOnly: true, fresh: !automatic, limitsRead: automatic ? "view" : "refresh" }) as const; // limitsOnly, fresh: upstream; limitsRead: fork
