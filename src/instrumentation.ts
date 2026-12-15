/**
 * Migrate at boot rather than on the first visit. Not awaited: a database
 * that is slow to answer must not stop the server listening, and every
 * request waits for the migration itself anyway.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const [{ ensureMigrated }, { logError }] = await Promise.all([
    import("@/lib/migrations"),
    import("@/lib/logging"),
  ]);
  ensureMigrated().catch((error: unknown) => {
    logError("Boot migration failed; it will be retried on the next request", {
      error: error instanceof Error ? error.message : "unknown error",
    });
  });
}
