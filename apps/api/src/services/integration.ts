import { ZodError } from "zod";
import { withWorkspace, type Pool, type Tx } from "@logaxp/db";
import { DomainError } from "../lib/errors.ts";

// A record of what each connected application sent and whether it worked. It
// feeds the settings screen: "last successful event" and "why the latest
// failure occurred". Only this platform's own error codes and messages are
// stored, never the request.

export type IntegrationKind = "ticket_created" | "identity_token_exchanged";

export interface IntegrationSource {
  workspaceId: string;
  applicationId: string;
  environmentId: string;
}

export async function recordIntegrationSuccess(tx: Tx, source: IntegrationSource, kind: IntegrationKind): Promise<void> {
  await tx.query(
    `INSERT INTO integration_events (workspace_id, application_id, environment_id, kind, outcome)
     VALUES ($1, $2, $3, $4, 'success')`,
    [source.workspaceId, source.applicationId, source.environmentId, kind],
  );
}

function describe(error: unknown): { code: string; message: string } | null {
  if (error instanceof DomainError) {
    const fields = (error.details as { fields?: unknown } | undefined)?.fields;
    const suffix = Array.isArray(fields) ? ` Fields: ${fields.join(", ")}.` : "";
    return { code: error.code, message: `${error.message}${suffix}` };
  }
  if (error instanceof ZodError) {
    const issue = error.issues[0];
    const where = issue?.path.join(".");
    return { code: "invalid_request", message: issue ? `${where ? `${where}: ` : ""}${issue.message}` : "The request is not valid." };
  }
  return null;
}

/**
 * Records a rejected request. Runs in its own transaction because the one
 * that failed has been rolled back. Never throws: failing to log a failure
 * must not change the response the caller gets.
 */
export async function recordIntegrationFailure(
  pool: Pool,
  source: IntegrationSource,
  kind: IntegrationKind,
  error: unknown,
): Promise<void> {
  const described = describe(error);
  if (!described) return; // An unexpected server error is ours, not the integration's.
  try {
    await withWorkspace(pool, source.workspaceId, (tx) =>
      tx.query(
        `INSERT INTO integration_events
           (workspace_id, application_id, environment_id, kind, outcome, error_code, error_message)
         VALUES ($1, $2, $3, $4, 'failure', $5, $6)`,
        [source.workspaceId, source.applicationId, source.environmentId, kind, described.code, described.message.slice(0, 500)],
      ),
    );
  } catch (loggingError) {
    console.error("could not record integration failure:", loggingError);
  }
}
