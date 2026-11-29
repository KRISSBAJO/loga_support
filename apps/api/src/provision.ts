import type { Pool } from "@logaxp/db";
import { apiKeyId, encryptSecret, hashPassword, hashToken, randomToken } from "./lib/secrets.ts";

// Creates a workspace with staff, one application and its credentials.
// Until self-serve signup ships (Release 3) this is the only way a workspace
// comes into existence. Runs as the owner role: the application role cannot
// create workspaces.

export interface ProvisionInput {
  slug: string;
  name: string;
  ticketPrefix: string;
  staff: { email: string; displayName: string; role: "admin" | "agent"; password: string }[];
  application: {
    name: string;
    slug: string;
    contextFields: { key: string; label: string; valueType: "string" | "number" | "boolean" | "timestamp" }[];
  };
  /** Team queues. `routes` lists the ticket categories sent to the team. */
  teams?: { name: string; isFallback?: boolean; members: string[]; routes?: string[] }[];
  /** Supplied by the caller so local development can use a known key. */
  sandboxApiKey: string;
  secretsKey: string;
}

export interface Provisioned {
  workspaceId: string;
  applicationId: string;
  sandboxEnvironmentId: string;
  /** Membership ID by staff email. */
  memberships: Record<string, string>;
  /** Team ID by team name. */
  teams: Record<string, string>;
  /** The sandbox identity-token signing secret and its key ID. Returned once; stored encrypted. */
  sandboxSigning: { keyId: string; secret: string };
}

export async function provisionWorkspace(ownerPool: Pool, input: ProvisionInput): Promise<Provisioned> {
  const client = await ownerPool.connect();
  try {
    await client.query("BEGIN");

    const workspace = await client.query<{ id: string }>(
      "INSERT INTO workspaces (slug, name, ticket_prefix) VALUES ($1, $2, $3) RETURNING id",
      [input.slug, input.name, input.ticketPrefix],
    );
    const workspaceId = workspace.rows[0]!.id;
    // Row-level security is forced, so even the owner must name the workspace.
    await client.query("SELECT set_config('app.workspace_id', $1, true)", [workspaceId]);

    const memberships: Record<string, string> = {};
    for (const person of input.staff) {
      const user = await client.query<{ id: string }>(
        `INSERT INTO staff_users (email, password_hash) VALUES ($1, $2)
         ON CONFLICT (email) DO UPDATE SET email = staff_users.email
         RETURNING id`,
        [person.email, await hashPassword(person.password)],
      );
      const membership = await client.query<{ id: string }>(
        `INSERT INTO staff_memberships (workspace_id, staff_user_id, display_name, role)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        [workspaceId, user.rows[0]!.id, person.displayName, person.role],
      );
      memberships[person.email] = membership.rows[0]!.id;
    }

    const application = await client.query<{ id: string }>(
      "INSERT INTO applications (workspace_id, name, slug) VALUES ($1, $2, $3) RETURNING id",
      [workspaceId, input.application.name, input.application.slug],
    );
    const applicationId = application.rows[0]!.id;

    const environmentIds: Record<string, string> = {};
    const signing: Record<string, { keyId: string; secret: string }> = {};
    for (const name of ["sandbox", "production"] as const) {
      const environment = await client.query<{ id: string }>(
        "INSERT INTO environments (workspace_id, application_id, name) VALUES ($1, $2, $3) RETURNING id",
        [workspaceId, applicationId, name],
      );
      const environmentId = environment.rows[0]!.id;
      environmentIds[name] = environmentId;

      // Each environment gets a signing secret for identity tokens (spec 4.2).
      signing[name] = { keyId: `sig_${name}_${randomToken(6)}`, secret: randomToken(32) };
      await client.query(
        `INSERT INTO app_credentials (workspace_id, application_id, environment_id, kind, key_id, secret_ciphertext)
         VALUES ($1, $2, $3, 'signing_secret', $4, $5)`,
        [workspaceId, applicationId, environmentId, signing[name]!.keyId, encryptSecret(signing[name]!.secret, input.secretsKey)],
      );
    }

    await client.query(
      `INSERT INTO app_credentials (workspace_id, application_id, environment_id, kind, key_id, secret_hash)
       VALUES ($1, $2, $3, 'api_key', $4, $5)`,
      [workspaceId, applicationId, environmentIds.sandbox, apiKeyId(input.sandboxApiKey), hashToken(input.sandboxApiKey)],
    );

    for (const [position, field] of input.application.contextFields.entries()) {
      await client.query(
        `INSERT INTO context_field_definitions (workspace_id, application_id, key, label, value_type, position)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [workspaceId, applicationId, field.key, field.label, field.valueType, position],
      );
    }

    const teams: Record<string, string> = {};
    for (const team of input.teams ?? []) {
      const created = await client.query<{ id: string }>(
        "INSERT INTO teams (workspace_id, name, is_fallback) VALUES ($1, $2, $3) RETURNING id",
        [workspaceId, team.name, team.isFallback ?? false],
      );
      const teamId = created.rows[0]!.id;
      teams[team.name] = teamId;
      for (const email of team.members) {
        const membershipId = memberships[email];
        if (!membershipId) throw new Error(`Team "${team.name}" lists unknown staff member ${email}`);
        await client.query(
          "INSERT INTO team_memberships (workspace_id, team_id, membership_id) VALUES ($1, $2, $3)",
          [workspaceId, teamId, membershipId],
        );
      }
      for (const category of team.routes ?? []) {
        await client.query(
          "INSERT INTO routing_rules (workspace_id, application_id, category, team_id) VALUES ($1, $2, $3, $4)",
          [workspaceId, applicationId, category, teamId],
        );
      }
    }

    await client.query(
      `INSERT INTO audit_log (workspace_id, actor_type, action, data)
       VALUES ($1, 'system', 'workspace.provisioned', $2)`,
      [workspaceId, JSON.stringify({ slug: input.slug })],
    );

    await client.query("COMMIT");
    return {
      workspaceId,
      applicationId,
      sandboxEnvironmentId: environmentIds.sandbox!,
      memberships,
      teams,
      sandboxSigning: signing.sandbox!,
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
