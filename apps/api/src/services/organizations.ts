import type { Tx } from "@logaxp/db";
import { DomainError } from "../lib/errors.ts";

// Customer organizations: the companies a business sells to, so a company's
// requests can be seen together. They belong to the customer desk.
//
// A person is in at most one organization. A request records the organization
// its sender belonged to when it arrived; moving the person moves their
// requests with them.

interface Actor {
  workspaceId: string;
  membershipId: string;
}

export interface OrganizationInput {
  name: string;
  domains?: string[] | undefined;
  notes?: string | null | undefined;
}

const notFound = () => new DomainError(404, "organization_not_found", "That organization does not exist.");

// Addresses anyone can have. Listing one would sweep strangers into a company.
const PUBLIC_MAIL = new Set(
  "gmail.com googlemail.com yahoo.com yahoo.co.uk ymail.com outlook.com hotmail.com live.com msn.com icloud.com me.com aol.com proton.me protonmail.com gmx.com mail.com zoho.com yandex.com".split(
    " ",
  ),
);
const DOMAIN = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** "@Acme.com " becomes "acme.com". Rejects what is not a domain, and domains anyone can have an address at. */
export function cleanDomains(domains: string[]): string[] {
  const cleaned = [...new Set(domains.map((domain) => domain.trim().toLowerCase().replace(/^@/, "")).filter(Boolean))];
  for (const domain of cleaned) {
    if (!DOMAIN.test(domain)) throw new DomainError(422, "invalid_domain", `"${domain}" is not an email domain. Use one such as acme.com.`);
    if (PUBLIC_MAIL.has(domain)) {
      throw new DomainError(422, "public_domain", `Anyone can have an address at ${domain}, so it cannot stand for one company.`);
    }
  }
  return cleaned;
}

async function audit(tx: Tx, actor: Actor, action: string, id: string, data: object): Promise<void> {
  await tx.query(
    `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data)
     VALUES ($1, 'staff', $2, $3, 'organization', $4, $5)`,
    [actor.workspaceId, actor.membershipId, action, id, JSON.stringify(data)],
  );
}

/** Puts a person in an organization (or, with null, in none) and takes their requests along. */
async function place(tx: Tx, workspaceId: string, contactId: string, organizationId: string | null): Promise<void> {
  if (organizationId) {
    await tx.query(
      `INSERT INTO organization_memberships (workspace_id, organization_id, contact_id) VALUES ($1, $2, $3)
       ON CONFLICT (workspace_id, contact_id) DO UPDATE SET organization_id = EXCLUDED.organization_id`,
      [workspaceId, organizationId, contactId],
    );
  } else {
    await tx.query("DELETE FROM organization_memberships WHERE contact_id = $1", [contactId]);
  }
  await tx.query("UPDATE tickets SET organization_id = $2 WHERE contact_id = $1 AND desk = 'customer' AND organization_id IS DISTINCT FROM $2", [
    contactId,
    organizationId,
  ]);
}

/**
 * The organization a new request belongs to. In order: the company the
 * connected application named, the one the sender is already in, the one that
 * lists their email domain. Null when none applies.
 */
export async function organizationForRequest(
  tx: Tx,
  workspaceId: string,
  contactId: string,
  declared?: { externalId: string; name: string } | undefined,
): Promise<string | null> {
  if (declared) {
    // The application's word on which company this is. The name it gave first is kept; the team can rename it.
    const upserted = await tx.query<{ id: string }>(
      `INSERT INTO customer_organizations (workspace_id, external_id, name) VALUES ($1, $2, $3)
       ON CONFLICT (workspace_id, external_id) WHERE external_id IS NOT NULL
       DO UPDATE SET updated_at = now()
       RETURNING id`,
      [workspaceId, declared.externalId, await freeName(tx, declared.name, declared.externalId)],
    );
    const id = upserted.rows[0]!.id;
    await place(tx, workspaceId, contactId, id);
    return id;
  }

  const member = await tx.query<{ organization_id: string }>("SELECT organization_id FROM organization_memberships WHERE contact_id = $1", [contactId]);
  if (member.rows[0]) return member.rows[0].organization_id;

  const byDomain = await tx.query<{ id: string }>(
    `SELECT o.id FROM contacts c JOIN customer_organizations o ON split_part(c.email::text, '@', 2) = ANY (o.domains)
      WHERE c.id = $1 AND c.email IS NOT NULL AND c.erased_at IS NULL
      ORDER BY o.created_at LIMIT 1`,
    [contactId],
  );
  if (!byDomain.rows[0]) return null;
  await place(tx, workspaceId, contactId, byDomain.rows[0].id);
  return byDomain.rows[0].id;
}

/** Names are unique. When an application names a company the team already has by hand, its id is added to tell them apart. */
async function freeName(tx: Tx, name: string, externalId: string): Promise<string> {
  const taken = await tx.query("SELECT 1 FROM customer_organizations WHERE lower(name) = lower($1) AND external_id IS DISTINCT FROM $2", [name, externalId]);
  return taken.rowCount === 0 ? name : `${name} (${externalId})`.slice(0, 200);
}

const SUMMARY = `o.id, o.name, o.domains, o.notes, o.external_id, o.created_at,
  (SELECT count(*)::int FROM organization_memberships m WHERE m.organization_id = o.id) AS people,
  (SELECT count(*)::int FROM tickets t WHERE t.organization_id = o.id) AS requests,
  (SELECT count(*)::int FROM tickets t WHERE t.organization_id = o.id AND t.status = 'open') AS open_requests,
  (SELECT max(t.created_at) FROM tickets t WHERE t.organization_id = o.id) AS last_request_at`;

export async function listOrganizations(tx: Tx, search?: string) {
  const { rows } = await tx.query(
    `SELECT ${SUMMARY} FROM customer_organizations o
      WHERE $1::text IS NULL OR o.name ILIKE '%' || $1 || '%' OR EXISTS (SELECT 1 FROM unnest(o.domains) d WHERE d ILIKE '%' || $1 || '%')
      ORDER BY open_requests DESC, lower(o.name) LIMIT 300`,
    [search ? search.replace(/[%_\\]/g, "\\$&") : null],
  );
  return rows;
}

export async function getOrganization(tx: Tx, id: string) {
  const found = await tx.query(`SELECT ${SUMMARY} FROM customer_organizations o WHERE o.id = $1`, [id]);
  if (!found.rows[0]) throw notFound();
  const people = await tx.query(
    `SELECT c.id, c.display_name AS name, c.email,
            (SELECT count(*)::int FROM tickets t WHERE t.contact_id = c.id AND t.organization_id = $1) AS requests
       FROM organization_memberships m JOIN contacts c ON c.id = m.contact_id
      WHERE m.organization_id = $1 ORDER BY lower(COALESCE(c.display_name, c.email::text, '')) LIMIT 300`,
    [id],
  );
  const requests = await tx.query(
    `SELECT t.id, t.reference, t.subject, t.status, t.created_at, c.display_name AS customer_name
       FROM tickets t JOIN contacts c ON c.workspace_id = t.workspace_id AND c.id = t.contact_id
      WHERE t.organization_id = $1 ORDER BY (t.status = 'open') DESC, t.created_at DESC LIMIT 100`,
    [id],
  );
  return { ...found.rows[0], members: people.rows, recent: requests.rows };
}

/** A domain stands for one organization. Then everyone already known at its domains is placed in it. */
async function claimDomains(tx: Tx, workspaceId: string, id: string, domains: string[]): Promise<void> {
  if (domains.length === 0) return;
  const clash = await tx.query<{ name: string; domain: string }>(
    `SELECT o.name, d AS domain FROM customer_organizations o, unnest(o.domains) d WHERE o.id <> $1 AND d = ANY ($2::text[]) LIMIT 1`,
    [id, domains],
  );
  if (clash.rows[0]) {
    throw new DomainError(409, "domain_taken", `${clash.rows[0].domain} already belongs to ${clash.rows[0].name}.`);
  }
  // People who wrote in before the domain was listed, and are in no organization yet.
  const unplaced = await tx.query<{ id: string }>(
    `SELECT c.id FROM contacts c
      WHERE c.email IS NOT NULL AND c.erased_at IS NULL AND split_part(c.email::text, '@', 2) = ANY ($1::text[])
        AND NOT EXISTS (SELECT 1 FROM organization_memberships m WHERE m.contact_id = c.id)
        AND NOT EXISTS (SELECT 1 FROM employees e WHERE e.contact_id = c.id)
      LIMIT 2000`,
    [domains],
  );
  for (const contact of unplaced.rows) await place(tx, workspaceId, contact.id, id);
}

async function nameFree(tx: Tx, name: string, except: string | null): Promise<void> {
  const taken = await tx.query("SELECT 1 FROM customer_organizations WHERE lower(name) = lower($1) AND id IS DISTINCT FROM $2", [name, except]);
  if (taken.rowCount) throw new DomainError(409, "name_taken", "There is already an organization with that name.");
}

export async function createOrganization(tx: Tx, actor: Actor, input: OrganizationInput) {
  const domains = cleanDomains(input.domains ?? []);
  await nameFree(tx, input.name, null);
  const { rows } = await tx.query<{ id: string }>(
    "INSERT INTO customer_organizations (workspace_id, name, notes) VALUES ($1, $2, $3) RETURNING id",
    [actor.workspaceId, input.name, input.notes || null],
  );
  const id = rows[0]!.id;
  await claimDomains(tx, actor.workspaceId, id, domains);
  await tx.query("UPDATE customer_organizations SET domains = $2 WHERE id = $1", [id, domains]);
  await audit(tx, actor, "organization.created", id, { name: input.name, domains });
  return getOrganization(tx, id);
}

export async function updateOrganization(tx: Tx, actor: Actor, id: string, changes: Partial<OrganizationInput>) {
  const current = await tx.query<{ name: string }>("SELECT name FROM customer_organizations WHERE id = $1 FOR UPDATE", [id]);
  if (!current.rows[0]) throw notFound();
  if (changes.name !== undefined) await nameFree(tx, changes.name, id);
  const domains = changes.domains === undefined ? undefined : cleanDomains(changes.domains);
  if (domains) await claimDomains(tx, actor.workspaceId, id, domains);
  await tx.query(
    `UPDATE customer_organizations SET
            name = COALESCE($2, name),
            domains = COALESCE($3::text[], domains),
            notes = CASE WHEN $4 THEN $5 ELSE notes END,
            updated_at = now()
      WHERE id = $1`,
    [id, changes.name ?? null, domains ?? null, changes.notes !== undefined, changes.notes || null],
  );
  await audit(tx, actor, "organization.updated", id, { name: changes.name ?? current.rows[0].name, ...(domains ? { domains } : {}) });
  return getOrganization(tx, id);
}

/** Removes the organization. Its people and their requests stay, in no organization. */
export async function deleteOrganization(tx: Tx, actor: Actor, id: string): Promise<void> {
  const found = await tx.query<{ name: string }>("SELECT name FROM customer_organizations WHERE id = $1 FOR UPDATE", [id]);
  if (!found.rows[0]) throw notFound();
  await tx.query("UPDATE tickets SET organization_id = NULL WHERE organization_id = $1", [id]);
  await tx.query("DELETE FROM organization_memberships WHERE organization_id = $1", [id]);
  await tx.query("DELETE FROM customer_organizations WHERE id = $1", [id]);
  await audit(tx, actor, "organization.deleted", id, { name: found.rows[0].name });
}

/** An agent says which organization a customer belongs to, or that they belong to none. */
export async function setContactOrganization(tx: Tx, actor: Actor, contactId: string, organizationId: string | null): Promise<void> {
  const contact = await tx.query("SELECT 1 FROM contacts WHERE id = $1 AND erased_at IS NULL", [contactId]);
  if (contact.rowCount === 0) throw new DomainError(404, "not_found", "Customer not found");
  if (await tx.query("SELECT 1 FROM employees WHERE contact_id = $1", [contactId]).then((found) => found.rowCount)) {
    throw new DomainError(422, "is_employee", "Organizations are for customers. This person is one of your employees.");
  }
  if (organizationId && (await tx.query("SELECT 1 FROM customer_organizations WHERE id = $1", [organizationId])).rowCount === 0) throw notFound();
  await place(tx, actor.workspaceId, contactId, organizationId);
  await audit(tx, actor, "organization.member_set", organizationId ?? contactId, { contact_id: contactId, organization_id: organizationId });
}

/** For the agent looking at a request: the sender's organization and what else it has open. */
export async function organizationForTicket(tx: Tx, ticketId: string) {
  const { rows } = await tx.query<{ id: string; name: string; notes: string | null; other_open: number }>(
    `SELECT o.id, o.name, o.notes,
            (SELECT count(*)::int FROM tickets x WHERE x.organization_id = o.id AND x.status = 'open' AND x.id <> t.id) AS other_open
       FROM tickets t JOIN customer_organizations o ON o.id = t.organization_id WHERE t.id = $1`,
    [ticketId],
  );
  return rows[0] ?? null;
}
