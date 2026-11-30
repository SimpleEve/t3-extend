// fork: thread graph. Which thread started each workflow run, so its step threads hang from it.
import type { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

export const WORKFLOW_RUN_STARTERS_TABLE = "fork_thread_relation_workflow_starters";

/** Created on use rather than by a numbered migration, which the fork does not add. */
export const ensureWorkflowRunStartersTable = Effect.fn("forkWorkflowRunStarters.ensureTable")(
  function* (sql: SqlClient.SqlClient) {
    yield* sql.unsafe(
      `CREATE TABLE IF NOT EXISTS ${WORKFLOW_RUN_STARTERS_TABLE} (
         run_id TEXT PRIMARY KEY,
         thread_id TEXT NOT NULL
       )`,
    );
    yield* sql.unsafe(
      `CREATE INDEX IF NOT EXISTS ${WORKFLOW_RUN_STARTERS_TABLE}_thread_idx
         ON ${WORKFLOW_RUN_STARTERS_TABLE}(thread_id)`,
    );
  },
);

/** Only the graph reads this, so a failure to record it never fails the run. */
export const recordWorkflowRunStarter = (
  sql: SqlClient.SqlClient,
  runId: string,
  threadId: ThreadId,
) =>
  ensureWorkflowRunStartersTable(sql).pipe(
    Effect.andThen(
      sql`INSERT INTO ${sql.literal(WORKFLOW_RUN_STARTERS_TABLE)} (run_id, thread_id)
          VALUES (${runId}, ${threadId}) ON CONFLICT DO NOTHING`,
    ),
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not record the thread that started a workflow run", {
        runId,
        cause,
      }),
    ),
    Effect.asVoid,
  );
