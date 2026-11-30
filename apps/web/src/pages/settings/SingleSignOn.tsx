import { ArrowLeft, Copy, KeyRound, Pencil } from "lucide-react";
import { Loading } from "../../components/Loading.tsx";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { PageHeading } from "../../components/Rail.tsx";
import { api, type Me, type RoleSummary, type SsoOverview } from "../../lib/api.ts";
import { clockTime } from "../../lib/time.ts";
import { toast } from "../../lib/toast.tsx";
import { darkPill, fieldClass, pillButton, primaryPill, quietButton, Switch } from "../../lib/ui.tsx";

// Single sign-on: the workspace's staff sign in through its own identity
// provider. The page shows what is set; the form opens only to change it.

const CARD = "rounded-3xl border border-line bg-surface shadow-card";

function Copyable({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-muted">{label}</p>
      <p className="mt-1 flex items-center gap-2">
        <span className="min-w-0 truncate font-mono text-[13px]">{value}</span>
        <button
          type="button"
          className={quietButton}
          onClick={() => void navigator.clipboard.writeText(value).then(() => toast.success("Copied."))}
          aria-label={`Copy ${label.toLowerCase()}`}
        >
          <Copy size={13} aria-hidden="true" />
          Copy
        </button>
      </p>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 border-t border-line py-3 first:border-t-0">
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 text-right font-medium">{children}</dd>
    </div>
  );
}

export function SingleSignOnSettings({ me, onError }: { me: Me; onError: (caught: unknown) => void }) {
  const [overview, setOverview] = useState<SsoOverview | null>(null);
  const [roles, setRoles] = useState<RoleSummary[]>([]);
  const [editing, setEditing] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const load = useCallback(() => api.sso().then(setOverview, onError), [onError]);
  useEffect(() => {
    void load();
    api.roles().then((result) => setRoles(result.roles), () => setRoles([]));
  }, [load]);

  if (editing && overview) {
    return (
      <ConnectionForm
        me={me}
        overview={overview}
        roles={roles}
        onClose={(saved) => {
          if (saved) setOverview(saved);
          setEditing(false);
        }}
        onError={onError}
      />
    );
  }

  const connection = overview?.connection ?? null;

  async function remove() {
    try {
      await api.removeSso();
      toast.success("Single sign-on removed. Everyone signs in with a password or an emailed link again.");
      setConfirmRemove(false);
      await load();
    } catch (error) {
      onError(error);
    }
  }

  return (
    <>
      <PageHeading trail="Settings" title="Single sign-on">
        Let your team sign in through your own identity provider, such as Google Workspace, Microsoft Entra or Okta, instead of a password
        kept here. Removing someone there then stops them signing in here.
      </PageHeading>

      {overview === null && <Loading />}

      {overview && !connection && (
        <section className={`${CARD} px-6 py-8 text-center`}>
          <span className="mx-auto grid size-12 place-items-center rounded-2xl bg-stage">
            <KeyRound size={20} aria-hidden="true" />
          </span>
          <p className="mt-4 text-lg font-medium tracking-tight">Not set up</p>
          <p className="mx-auto mt-2 max-w-md leading-relaxed text-muted">
            You will need an application at your provider, set up for OpenID Connect or for SAML. Give the provider this workspace's
            addresses, shown below, and bring back what it gives you.
          </p>
          <button onClick={() => setEditing(true)} className={`${primaryPill} mt-5`}>
            Set up single sign-on
          </button>
        </section>
      )}

      {overview && connection && (
        <section className={`${CARD} px-6 py-5`}>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
            <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${connection.enabled ? "bg-verified-soft text-verified" : "bg-sunken text-muted"}`}>
              {connection.enabled ? "On" : "Switched off"}
            </span>
            <button onClick={() => setEditing(true)} className={pillButton}>
              <Pencil size={14} aria-hidden="true" />
              Edit
            </button>
          </div>
          <dl>
            <Row label="Provider">
              <span className="break-all font-mono text-[13px]">{connection.protocol === "saml" ? connection.saml_idp_issuer : connection.issuer}</span>
            </Row>
            <Row label="Spoken to by">{connection.protocol === "saml" ? "SAML 2.0" : "OpenID Connect"}</Row>
            {connection.protocol === "saml" && overview.saml.certificate_expires_at && (
              <Row label="Provider's certificate">
                {Date.parse(overview.saml.certificate_expires_at) - Date.now() < 30 * 86_400_000 ? (
                  <span className="text-danger">Runs out {clockTime(overview.saml.certificate_expires_at)}. Paste the new one before then.</span>
                ) : (
                  `Good until ${new Date(overview.saml.certificate_expires_at).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })}`
                )}
              </Row>
            )}
            <Row label="Who may sign in">Anyone the provider vouches for at {connection.email_domains.join(", ")}</Row>
            <Row label="People not on the team yet">
              {connection.auto_provision
                ? `Added as ${roles.find((role) => role.id === connection.default_custom_role_id)?.name ?? "an agent"} when they first sign in`
                : "Turned away until an administrator invites them"}
            </Row>
            <Row label="Passwords">{connection.enforced ? "Agents must use single sign-on. Administrators may still use a password." : "Still allowed for everyone"}</Row>
            <Row label="Last used">{connection.last_sign_in_at ? clockTime(connection.last_sign_in_at) : "Not yet"}</Row>
          </dl>
        </section>
      )}

      {overview && (
        <section className={`${CARD} mt-6 grid gap-5 px-6 py-5 sm:grid-cols-2`}>
          {connection?.protocol !== "saml" && <Copyable label="OpenID Connect: redirect address, to give your provider" value={overview.callback_url} />}
          {connection?.protocol !== "oidc" && (
            <>
              <Copyable label="SAML: reply address (ACS URL), to give your provider" value={overview.saml.acs_url} />
              <Copyable label="SAML: this workspace's name (entity ID, or audience)" value={overview.saml.entity_id} />
            </>
          )}
          <Copyable label="Sign-in address, to give your team" value={overview.sign_in_url} />
        </section>
      )}

      {connection && (
        <div className="mt-6 flex flex-wrap items-center gap-2">
          {confirmRemove ? (
            <>
              <span className="text-muted">Remove it? People added through it keep their place but will need a sign-in link.</span>
              <button onClick={() => void remove()} className={darkPill}>
                Remove
              </button>
              <button onClick={() => setConfirmRemove(false)} className={pillButton}>
                Keep
              </button>
            </>
          ) : (
            <button onClick={() => setConfirmRemove(true)} className={quietButton}>
              Remove single sign-on
            </button>
          )}
        </div>
      )}
    </>
  );
}

function ConnectionForm(props: {
  me: Me;
  overview: SsoOverview;
  roles: RoleSummary[];
  onClose: (saved?: SsoOverview) => void;
  onError: (caught: unknown) => void;
}) {
  const existing = props.overview.connection;
  const [protocol, setProtocol] = useState<"oidc" | "saml">(existing?.protocol ?? "oidc");
  const [issuer, setIssuer] = useState(existing?.issuer ?? "");
  const [clientId, setClientId] = useState(existing?.client_id ?? "");
  const [entryPoint, setEntryPoint] = useState(existing?.saml_entry_point ?? "");
  const [idpIssuer, setIdpIssuer] = useState(existing?.saml_idp_issuer ?? "");
  const [certificate, setCertificate] = useState(existing?.saml_idp_cert ?? "");
  const [secret, setSecret] = useState("");
  const [domains, setDomains] = useState(existing?.email_domains.join(", ") ?? "");
  const [enabled, setEnabled] = useState(existing?.enabled ?? true);
  const [autoProvision, setAutoProvision] = useState(existing?.auto_provision ?? true);
  const [roleId, setRoleId] = useState(existing?.default_custom_role_id ?? "");
  const [enforced, setEnforced] = useState(existing?.enforced ?? false);
  const [busy, setBusy] = useState(false);

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const saved = await api.saveSso({
        protocol,
        ...(protocol === "saml"
          ? { saml_entry_point: entryPoint.trim(), saml_idp_issuer: idpIssuer.trim(), saml_idp_cert: certificate.trim() }
          : { issuer: issuer.trim(), client_id: clientId.trim(), ...(secret ? { client_secret: secret } : {}) }),
        email_domains: domains.split(/[\s,;]+/).filter(Boolean),
        enabled,
        auto_provision: autoProvision,
        default_desks: existing?.default_desks ?? ["customer"],
        default_custom_role_id: roleId || null,
        enforced,
      });
      toast.success(protocol === "saml" ? "Saved. Try it from a private window before you require it." : "Saved. The provider answered and is who it says it is.");
      props.onClose(saved);
    } catch (error) {
      props.onError(error);
      setBusy(false);
    }
  }

  const toggle = (label: string, detail: string, checked: boolean, onChange: (next: boolean) => void) => (
    <div className="flex items-start justify-between gap-4 border-t border-line py-4 first:border-t-0">
      <div className="min-w-0">
        <p className="font-medium">{label}</p>
        <p className="mt-0.5 text-xs leading-relaxed text-muted">{detail}</p>
      </div>
      <Switch checked={checked} label={label} onChange={onChange} />
    </div>
  );

  return (
    <form onSubmit={save}>
      <button type="button" onClick={() => props.onClose()} className={`${pillButton} mb-6`}>
        <ArrowLeft size={15} aria-hidden="true" />
        Single sign-on
      </button>
      <h1 className="mb-6 text-[2rem] font-medium leading-tight tracking-[-0.035em]">{existing ? "Edit the connection" : "Set up single sign-on"}</h1>

      <section className={`${CARD} space-y-5 px-6 py-6`}>
        <div>
          <p className="font-medium">How your provider is set up</p>
          <div role="radiogroup" aria-label="How your provider is set up" className="mt-2 flex flex-wrap gap-2">
            {(
              [
                ["oidc", "OpenID Connect"],
                ["saml", "SAML 2.0"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={protocol === value}
                onClick={() => setProtocol(value)}
                className={`h-10 rounded-full border px-4 font-medium transition-colors ${protocol === value ? "border-ink bg-ink text-white" : "border-line-strong hover:bg-canvas"}`}
              >
                {label}
              </button>
            ))}
          </div>
          {existing && existing.protocol !== protocol && (
            <p className="mt-2 text-xs leading-relaxed text-muted">Saving replaces the {existing.protocol === "saml" ? "SAML" : "OpenID Connect"} connection you have now.</p>
          )}
        </div>
        {protocol === "saml" && (
          <>
            <div className="grid gap-4 rounded-2xl bg-canvas p-4 sm:grid-cols-2">
              <Copyable label="Reply address (ACS URL), to give your provider" value={props.overview.saml.acs_url} />
              <Copyable label="This workspace's name (entity ID, or audience)" value={props.overview.saml.entity_id} />
            </div>
            <label className="block font-medium">
              Sign-in address at your provider
              <input className={`${fieldClass} mt-2 font-mono text-[13px]`} value={entryPoint} onChange={(event) => setEntryPoint(event.target.value)} placeholder="https://your-provider.example/app/sso/saml" required />
              <span className="mt-1.5 block text-xs font-normal text-muted">Often called the SSO URL or SAML endpoint. It must be an https address.</span>
            </label>
            <label className="block font-medium">
              Your provider's name for itself
              <input className={`${fieldClass} mt-2 font-mono text-[13px]`} value={idpIssuer} onChange={(event) => setIdpIssuer(event.target.value)} placeholder="http://www.okta.com/exk123" required />
              <span className="mt-1.5 block text-xs font-normal text-muted">Often called the issuer or the identity provider's entity ID. Copy it exactly.</span>
            </label>
            <label className="block font-medium">
              Your provider's signing certificate
              <textarea
                className="mt-2 min-h-32 w-full rounded-xl border border-line bg-surface px-3 py-2.5 font-mono text-[12px] font-normal leading-relaxed placeholder:text-muted"
                value={certificate}
                onChange={(event) => setCertificate(event.target.value)}
                placeholder="-----BEGIN CERTIFICATE-----"
                spellCheck={false}
                required
              />
              <span className="mt-1.5 block text-xs font-normal text-muted">
                The X.509 certificate, pasted whole. It is public, not a secret. When your provider replaces it, paste the new one here.
              </span>
            </label>
          </>
        )}
        {protocol === "oidc" && (
          <label className="block font-medium">
            Issuer address
            <input className={`${fieldClass} mt-2 font-mono text-[13px]`} value={issuer} onChange={(event) => setIssuer(event.target.value)} placeholder="https://accounts.google.com" required />
            <span className="mt-1.5 block text-xs font-normal text-muted">Exactly as your provider shows it. It must be an https address.</span>
          </label>
        )}
        <div className={protocol === "oidc" ? "grid gap-4 sm:grid-cols-2" : "hidden"}>
          <label className="block font-medium">
            Client ID
            <input className={`${fieldClass} mt-2 font-mono text-[13px]`} value={clientId} onChange={(event) => setClientId(event.target.value)} required={protocol === "oidc"} />
          </label>
          <label className="block font-medium">
            Client secret
            <input
              type="password"
              autoComplete="off"
              className={`${fieldClass} mt-2 font-mono text-[13px]`}
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
              placeholder={existing?.protocol === "oidc" ? "Leave empty to keep the one saved" : ""}
              required={protocol === "oidc" && existing?.protocol !== "oidc"}
            />
          </label>
        </div>
        <label className="block font-medium">
          Email domains that may sign in
          <input className={`${fieldClass} mt-2`} value={domains} onChange={(event) => setDomains(event.target.value)} placeholder="yourcompany.com" required />
          <span className="mt-1.5 block text-xs font-normal text-muted">Someone at any other domain is turned away, whatever the provider says.</span>
        </label>

        <div className="rounded-2xl border border-line px-4">
          {toggle("Switched on", "Off keeps the settings but nobody can sign in this way.", enabled, setEnabled)}
          {toggle(
            "Add people as they arrive",
            "Someone at one of your domains who is not on the team yet is added as an agent the first time they sign in. Off, they are turned away until invited.",
            autoProvision,
            setAutoProvision,
          )}
          {toggle(
            "Require it for agents",
            "Agents can no longer sign in with a password or an emailed link. Administrators still can, so a problem at the provider cannot lock you out.",
            enforced,
            setEnforced,
          )}
        </div>

        {autoProvision && props.roles.length > 0 && (
          <label className="block font-medium">
            Role for people added this way
            <select className="mt-2 h-10 w-full rounded-xl border border-line bg-surface px-3 text-sm font-medium" value={roleId} onChange={(event) => setRoleId(event.target.value)}>
              <option value="">Agent</option>
              {props.roles.map((role) => (
                <option key={role.id} value={role.id}>
                  {role.name}
                </option>
              ))}
            </select>
          </label>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" disabled={busy || !issuer.trim() || !clientId.trim() || !domains.trim() || (!existing && !secret)} className={primaryPill}>
            {busy ? "Checking the provider…" : "Save"}
          </button>
          <button type="button" onClick={() => props.onClose()} className={pillButton}>
            Cancel
          </button>
          <p className="text-xs text-muted">Saving asks the provider to answer at that address first.</p>
        </div>
      </section>
    </form>
  );
}
