import { SignJWT } from "jose";
import { createPool, loadRootEnv, randomToken, requireEnv } from "@logaxp/db";
import { decryptSecret } from "../lib/secrets.ts";

// Development tool. Plays the part of a connected app's backend: signs a
// short-lived identity token for one of its users, with verified context, and
// prints the portal link the app would send that user to.
//
//   pnpm portal:link
//   pnpm portal:link -- --workspace omoshow --user omo-user-1002 --name "Daniel Mensah" --email daniel@example.com
//
// A real integration does exactly what signIdentityToken does, on its own server.

function option(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? (process.argv[index + 1] ?? fallback) : fallback;
}

loadRootEnv();
const workspace = option("workspace", "omoshow");
const user = option("user", "omo-user-1001");
const context = JSON.parse(
  option(
    "context",
    JSON.stringify({
      booking_reference: "OMS-51077",
      event_name: "Riverside Comedy Hour",
      payment_status: "captured",
      app_version: "3.4.2",
    }),
  ),
) as Record<string, string | number | boolean>;

const pool = createPool(requireEnv("DATABASE_OWNER_URL"));
try {
  const { rows } = await pool.query<{ key_id: string; secret_ciphertext: string }>(
    `SELECT c.key_id, c.secret_ciphertext
       FROM app_credentials c
       JOIN workspaces w ON w.id = c.workspace_id
       JOIN environments e ON e.id = c.environment_id
      WHERE w.slug = $1 AND c.kind = 'signing_secret' AND e.name = 'sandbox' AND c.revoked_at IS NULL
      LIMIT 1`,
    [workspace],
  );
  const key = rows[0];
  if (!key) throw new Error(`No sandbox signing secret found for workspace "${workspace}". Run pnpm db:seed first.`);

  const secret = new TextEncoder().encode(decryptSecret(key.secret_ciphertext, requireEnv("SECRETS_KEY")));
  const token = await new SignJWT({ email: option("email", "amara@example.com"), name: option("name", "Amara Obi"), context })
    .setProtectedHeader({ alg: "HS256", kid: key.key_id })
    .setSubject(user)
    .setJti(randomToken(16))
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(secret);

  const base = process.env.PORTAL_BASE_DOMAIN ?? "help.localhost:4301";
  const scheme = process.env.PORTAL_SCHEME ?? "http";
  // The token rides in the fragment, which browsers never send to a server or log.
  console.log(`${scheme}://${workspace}.${base}/start#identity=${token}`);
  console.error("\nValid for five minutes and usable once.");
} finally {
  await pool.end();
}
