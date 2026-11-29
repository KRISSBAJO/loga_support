import { enqueueJob, JOBS, withTransaction, type Pool, type SendSignupEmailPayload, type Tx } from "@logaxp/db";
import type { Config } from "../config.ts";
import { createStaffSession } from "../lib/auth.ts";
import { DomainError } from "../lib/errors.ts";
import { enableEmployeeDesk } from "./employeeDesk.ts";
import { encryptSecret, hashPassword, hashToken, randomToken } from "../lib/secrets.ts";

// Self-serve registration.
//
//   1. start      the person fills in the steps; a pending registration is
//                 saved and a verification link is emailed to them.
//   2. verify     the link proves the email address is theirs.
//   3. complete   they choose a workspace address (and a password, unless they
//                 already have an account). The workspace is created with a
//                 default application and team, and they are signed in.
//
// Nothing a visitor types creates a workspace until the email is verified.

export const COMPANY_SIZES = ["1-9", "10-49", "50-99", "100-249", "250-499", "500-999", "1000-4999", "5000+"] as const;
export const USE_CASES = ["customers", "employees", "both"] as const;

/** How long a verification link works. */
const SIGNUP_HOURS = 24;

/** Addresses that would be confused with the platform's own hostnames. */
const RESERVED_SLUGS = new Set([
  "www", "app", "api", "admin", "help", "files", "reply", "mail", "email", "support", "status", "docs", "blog",
  "login", "signup", "signin", "account", "billing", "static", "assets", "cdn", "test", "staging", "demo", "root",
]);
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;

export interface StartSignupInput {
  email: string;
  firstName: string;
  lastName: string;
  phone?: string | undefined;
  companyName: string;
  companySize: (typeof COMPANY_SIZES)[number];
  useCase: (typeof USE_CASES)[number];
  acceptedTerms: boolean;
}

/** Saves the registration and queues its verification email. */
export async function startSignup(pool: Pool, config: Config, input: StartSignupInput): Promise<void> {
  // Agreement is recorded only against terms that actually exist.
  if (config.termsUrl && !input.acceptedTerms) {
    throw new DomainError(422, "terms_required", "Please accept the terms to create an account.");
  }
  await withTransaction(pool, async (tx) => {
    const created = await tx.query<{ id: string }>(
      `INSERT INTO signups
         (email, first_name, last_name, phone, company_name, company_size, use_case,
          terms_url, terms_accepted_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CASE WHEN $8::text IS NULL THEN NULL ELSE now() END,
               now() + make_interval(hours => $9))
       RETURNING id`,
      [
        input.email,
        input.firstName,
        input.lastName,
        input.phone ?? null,
        input.companyName,
        input.companySize,
        input.useCase,
        config.termsUrl,
        SIGNUP_HOURS,
      ],
    );
    const payload: SendSignupEmailPayload = { signupId: created.rows[0]!.id };
    await enqueueJob(tx, JOBS.sendSignupEmail, payload);
  });
}

/** Sends the link again for the most recent unfinished registration, if there is one. */
export async function resendSignupEmail(pool: Pool, email: string): Promise<void> {
  await withTransaction(pool, async (tx) => {
    const pending = await tx.query<{ id: string }>(
      `SELECT id FROM signups
        WHERE email = $1 AND completed_at IS NULL AND expires_at > now()
        ORDER BY created_at DESC
        LIMIT 1`,
      [email],
    );
    const signupId = pending.rows[0]?.id;
    if (!signupId) return;
    const payload: SendSignupEmailPayload = { signupId };
    await enqueueJob(tx, JOBS.sendSignupEmail, payload);
  });
}

interface PendingSignup {
  id: string;
  email: string;
  first_name: string;
  last_name: string;
  company_name: string;
  use_case: (typeof USE_CASES)[number];
}

const expiredLink = () =>
  new DomainError(401, "signup_link_expired", "This link has expired or was already used. Please register again.");

async function pendingByToken(db: Pool | Tx, token: string): Promise<PendingSignup> {
  const { rows } = await db.query<PendingSignup>(
    `SELECT id, email, first_name, last_name, company_name, use_case
       FROM signups
      WHERE token_hash = $1 AND completed_at IS NULL AND expires_at > now()`,
    [hashToken(token)],
  );
  const signup = rows[0];
  if (!signup) throw expiredLink();
  return signup;
}

export function slugFromName(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30)
    .replace(/-+$/, "");
  return SLUG_PATTERN.test(slug) && !RESERVED_SLUGS.has(slug) ? slug : "";
}

/** Why an address cannot be used, or null if its form is acceptable. */
export function slugProblem(slug: string): string | null {
  if (!SLUG_PATTERN.test(slug)) {
    return "Use 3 to 40 lowercase letters, digits or hyphens, starting and ending with a letter or digit.";
  }
  if (RESERVED_SLUGS.has(slug)) return "That address is reserved. Please choose another.";
  return null;
}

export async function slugAvailable(pool: Pool, slug: string): Promise<boolean> {
  if (slugProblem(slug)) return false;
  const found = await pool.query<{ id: string | null }>("SELECT resolve_workspace_by_slug($1) AS id", [slug]);
  return !found.rows[0]?.id;
}

/** What the "finish setting up" screen needs. Does not use up the link. */
export async function verifySignup(pool: Pool, token: string) {
  const signup = await pendingByToken(pool, token);
  const needs = await pool.query<{ needs: boolean }>("SELECT signup_needs_password($1) AS needs", [signup.id]);
  const suggestion = slugFromName(signup.company_name);
  return {
    email: signup.email,
    first_name: signup.first_name,
    company_name: signup.company_name,
    suggested_slug: suggestion && (await slugAvailable(pool, suggestion)) ? suggestion : "",
    needs_password: needs.rows[0]!.needs,
  };
}


function ticketPrefix(companyName: string): string {
  const letters = companyName.normalize("NFKD").replace(/[^A-Za-z]/g, "").toUpperCase();
  return letters.length >= 2 ? letters.slice(0, 3) : "REQ";
}

export interface CompleteSignupInput {
  token: string;
  slug: string;
  password?: string | undefined;
}

/** Creates the workspace and signs its first administrator in. */
export async function completeSignup(pool: Pool, config: Config, input: CompleteSignupInput) {
  const problem = slugProblem(input.slug);
  if (problem) throw new DomainError(422, "invalid_workspace_address", problem);

  // Hashed before the transaction opens: it is deliberately slow.
  const passwordHash = input.password ? await hashPassword(input.password) : null;

  try {
    return await withTransaction(pool, async (tx) => {
      const signup = await pendingByToken(tx, input.token);
      const needs = await tx.query<{ needs: boolean }>("SELECT signup_needs_password($1) AS needs", [signup.id]);
      if (needs.rows[0]!.needs && !passwordHash) {
        throw new DomainError(422, "password_required", "Please choose a password.");
      }

      const created = await tx.query<{
        new_workspace_id: string;
        new_staff_user_id: string;
        new_membership_id: string;
      }>("SELECT * FROM create_workspace_for_signup($1, $2, $3, $4, $5)", [
        signup.id,
        input.slug,
        signup.company_name,
        ticketPrefix(signup.company_name),
        passwordHash,
      ]);
      const ids = created.rows[0]!;
      const workspaceId = ids.new_workspace_id;

      // From here the transaction is scoped to the new workspace, and the rest
      // of its setup is ordinary tenant data written under row-level security.
      const team = await tx.query<{ id: string }>(
        "INSERT INTO teams (workspace_id, name, is_fallback) VALUES ($1, 'General', true) RETURNING id",
        [workspaceId],
      );
      await tx.query("INSERT INTO team_memberships (workspace_id, team_id, membership_id) VALUES ($1, $2, $3)", [
        workspaceId,
        team.rows[0]!.id,
        ids.new_membership_id,
      ]);

      const application = await tx.query<{ id: string }>(
        "INSERT INTO applications (workspace_id, name, slug) VALUES ($1, $2, 'main') RETURNING id",
        [workspaceId, signup.company_name],
      );
      for (const name of ["sandbox", "production"]) {
        const environment = await tx.query<{ id: string }>(
          "INSERT INTO environments (workspace_id, application_id, name) VALUES ($1, $2, $3) RETURNING id",
          [workspaceId, application.rows[0]!.id, name],
        );
        // A signing secret per environment, so the help center can accept
        // identity tokens as soon as the company's backend is given the secret.
        await tx.query(
          `INSERT INTO app_credentials (workspace_id, application_id, environment_id, kind, key_id, secret_ciphertext)
           VALUES ($1, $2, $3, 'signing_secret', $4, $5)`,
          [
            workspaceId,
            application.rows[0]!.id,
            environment.rows[0]!.id,
            `sig_${name}_${randomToken(6)}`,
            encryptSecret(randomToken(32), config.secretsKey),
          ],
        );
      }
      await tx.query(
        `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, data)
         VALUES ($1, 'staff', $2, 'workspace.created', $3)`,
        [workspaceId, ids.new_membership_id, JSON.stringify({ slug: input.slug, via: "signup" })],
      );

      // A team that said it supports its own employees starts with that desk
      // ready. One that supports only employees starts there.
      if (signup.use_case !== "customers") {
        await enableEmployeeDesk(tx, { workspaceId, membershipId: ids.new_membership_id });
        if (signup.use_case === "employees") {
          await tx.query("UPDATE staff_memberships SET desks = '{employee}' WHERE id = $1", [ids.new_membership_id]);
        }
      }

      const session = await createStaffSession(tx, {
        staffUserId: ids.new_staff_user_id,
        workspaceId,
        membershipId: ids.new_membership_id,
      });
      return { session, workspace: { slug: input.slug, name: signup.company_name } };
    });
  } catch (error) {
    const code = (error as { code?: string }).code;
    // Two people racing for the same address: the unique index decides.
    if (code === "23505") {
      throw new DomainError(409, "workspace_address_taken", "That address is already taken. Please choose another.");
    }
    if (code === "P0001") throw expiredLink();
    throw error;
  }
}
