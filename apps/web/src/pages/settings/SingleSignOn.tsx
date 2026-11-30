import { Copy, Globe, KeyRound, Link2, Pencil, Settings2, ShieldAlert, SlidersHorizontal, Trash2 } from "lucide-react";
import { Loading } from "../../components/Loading.tsx";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { PageHeading } from "../../components/Rail.tsx";
import { CardHeader, CardSection, Field, FIELD_LABEL, FormPage, SectionHeading, Segmented, SETTINGS_CARD, StatusPill, ToggleRow } from "../../components/SettingsKit.tsx";
import { api, type Me, type RoleSummary, type SsoOverview } from "../../lib/api.ts";
import { clockTime } from "../../lib/time.ts";
import { toast } from "../../lib/toast.tsx";
import { darkPill, fieldClass, pillButton, primaryPill, quietButton, Switch } from "../../lib/ui.tsx";

// Single sign-on: the workspace's staff sign in through its own identity
// provider. The page shows what is set; the form opens only to change it.

function Copyable({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <p className={FIELD_LABEL}>{label}</p>
      <p className="mt-2 flex items-center gap-2 rounded-xl bg-stage py-1.5 pl-3.5 pr-1.5">
        <span className="min-w-0 flex-1 truncate font-mono text-[13px]">{value}</span>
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
    <div className="grid gap-x-8 gap-y-1 py-3.5 first:pt-0 last:pb-0 sm:grid-cols-[13rem_1fr] [&+&]:border-t [&+&]:border-line">
      <dt className="text-[14px] text-muted">{label}</dt>
      <dd className="min-w-0 text-[14px] font-medium leading-relaxed">{children}</dd>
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

      {overview && (
        <div className="space-y-6">
          {!connection && (
            <section className={SETTINGS_CARD}>
              <CardHeader
                icon={KeyRound}
                tone="plain"
                title="Not set up"
                description="You will need an application at your provider, set up for OpenID Connect or for SAML. Give the provider this workspace's addresses, shown below, and bring back what it gives you."
                meta={<StatusPill tone="muted">Off</StatusPill>}
                aside={
                  <button onClick={() => setEditing(true)} className={primaryPill}>
                    Set up single sign-on
                  </button>
                }
              />
            </section>
          )}

          {connection && (
            <section className={SETTINGS_CARD}>
              <CardHeader
                icon={KeyRound}
                tone={connection.enabled ? "good" : "muted"}
                title="Your identity provider"
                description={connection.protocol === "saml" ? "Connected through SAML 2.0." : "Connected through OpenID Connect."}
                meta={
                  connection.enabled ? (
                    <StatusPill tone="good" dot>
                      On
                    </StatusPill>
                  ) : (
                    <StatusPill tone="muted">Switched off</StatusPill>
                  )
                }
                aside={
                  <button onClick={() => setEditing(true)} className={pillButton}>
                    <Pencil size={14} aria-hidden="true" />
                    Edit
                  </button>
                }
              />
              <CardSection>
                <SectionHeading icon={SlidersHorizontal} title="How it is set" />
                <dl className="mt-4">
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
              </CardSection>
              <CardSection>
                <div className="flex flex-wrap items-center gap-2">
                  {confirmRemove ? (
                    <>
                      <span className="mr-1 text-[14px] text-muted">Remove it? People added through it keep their place but will need a sign-in link.</span>
                      <button onClick={() => void remove()} className={darkPill}>
                        Remove
                      </button>
                      <button onClick={() => setConfirmRemove(false)} className={pillButton}>
                        Keep
                      </button>
                    </>
                  ) : (
                    <button onClick={() => setConfirmRemove(true)} className={`${quietButton} -ml-2.5`}>
                      <Trash2 size={13} aria-hidden="true" />
                      Remove single sign-on
                    </button>
                  )}
                </div>
              </CardSection>
            </section>
          )}

          <section className={SETTINGS_CARD}>
            <CardHeader icon={Link2} tone="plain" title="Addresses" description="What your provider needs from this workspace, and the address your team signs in at." />
            <CardSection>
              <div className="grid gap-6 sm:grid-cols-2">
                {connection?.protocol !== "saml" && <Copyable label="OpenID Connect: redirect address, to give your provider" value={overview.callback_url} />}
                {connection?.protocol !== "oidc" && (
                  <>
                    <Copyable label="SAML: reply address (ACS URL), to give your provider" value={overview.saml.acs_url} />
                    <Copyable label="SAML: this workspace's name (entity ID, or audience)" value={overview.saml.entity_id} />
                  </>
                )}
                <Copyable label="Sign-in address, to give your team" value={overview.sign_in_url} />
              </div>
            </CardSection>
          </section>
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
    <ToggleRow title={label} control={<Switch checked={checked} label={label} onChange={onChange} />}>
      {detail}
    </ToggleRow>
  );
  const mono = `${fieldClass} h-11 font-mono text-[13px]`;

  return (
    <FormPage
      back={{ label: "Single sign-on", onClick: () => props.onClose() }}
      icon={KeyRound}
      title={existing ? "Edit the connection" : "Set up single sign-on"}
      description="Tell us where your identity provider is, who may sign in through it, and what happens to people it sends."
      onSubmit={save}
      wide
      note="Saving asks the provider to answer at that address first."
      actions={
        <>
          <button type="button" onClick={() => props.onClose()} className={pillButton}>
            Cancel
          </button>
          <button type="submit" disabled={busy || !domains.trim() || (protocol === "saml" ? !entryPoint.trim() || !idpIssuer.trim() || !certificate.trim() : !issuer.trim() || !clientId.trim() || (!existing && !secret))} className={primaryPill}>
            {busy ? "Checking the provider…" : "Save"}
          </button>
        </>
      }
    >
      <div>
        <p className={FIELD_LABEL}>How your provider is set up</p>
        <div className="mt-2">
          <Segmented
            label="How your provider is set up"
            options={[
              ["oidc", "OpenID Connect"],
              ["saml", "SAML 2.0"],
            ]}
            value={protocol}
            onChange={setProtocol}
          />
        </div>
        {existing && existing.protocol !== protocol && (
          <p className="mt-2 text-xs leading-relaxed text-muted">Saving replaces the {existing.protocol === "saml" ? "SAML" : "OpenID Connect"} connection you have now.</p>
        )}
      </div>

      <div className="space-y-6">
        <SectionHeading icon={Settings2} title="Your provider" />
        {protocol === "saml" && (
          <>
            <div className="grid gap-5 rounded-2xl border border-line p-5 sm:grid-cols-2">
              <Copyable label="Reply address (ACS URL), to give your provider" value={props.overview.saml.acs_url} />
              <Copyable label="This workspace's name (entity ID, or audience)" value={props.overview.saml.entity_id} />
            </div>
            <Field label="Sign-in address at your provider" hint="Often called the SSO URL or SAML endpoint. It must be an https address.">
              <input className={mono} value={entryPoint} onChange={(event) => setEntryPoint(event.target.value)} placeholder="https://your-provider.example/app/sso/saml" required />
            </Field>
            <Field label="Your provider's name for itself" hint="Often called the issuer or the identity provider's entity ID. Copy it exactly.">
              <input className={mono} value={idpIssuer} onChange={(event) => setIdpIssuer(event.target.value)} placeholder="http://www.okta.com/exk123" required />
            </Field>
            <Field label="Your provider's signing certificate" hint="The X.509 certificate, pasted whole. It is public, not a secret. When your provider replaces it, paste the new one here.">
              <textarea
                className="min-h-32 w-full rounded-xl border border-line bg-surface px-3 py-2.5 font-mono text-[12px] font-normal leading-relaxed placeholder:text-muted"
                value={certificate}
                onChange={(event) => setCertificate(event.target.value)}
                placeholder="-----BEGIN CERTIFICATE-----"
                spellCheck={false}
                required
              />
            </Field>
          </>
        )}
        {protocol === "oidc" && (
          <Field label="Issuer address" hint="Exactly as your provider shows it. It must be an https address.">
            <input className={mono} value={issuer} onChange={(event) => setIssuer(event.target.value)} placeholder="https://accounts.google.com" required />
          </Field>
        )}
        <div className={protocol === "oidc" ? "grid gap-5 sm:grid-cols-2" : "hidden"}>
          <Field label="Client ID">
            <input className={mono} value={clientId} onChange={(event) => setClientId(event.target.value)} required={protocol === "oidc"} />
          </Field>
          <Field label="Client secret">
            <input
              type="password"
              autoComplete="off"
              className={mono}
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
              placeholder={existing?.protocol === "oidc" ? "Leave empty to keep the one saved" : ""}
              required={protocol === "oidc" && existing?.protocol !== "oidc"}
            />
          </Field>
        </div>
      </div>

      <div className="space-y-6">
        <SectionHeading icon={Globe} title="Who may sign in" />
        <Field label="Email domains that may sign in" hint="Someone at any other domain is turned away, whatever the provider says.">
          <input className={`${fieldClass} h-11 text-[15px]`} value={domains} onChange={(event) => setDomains(event.target.value)} placeholder="yourcompany.com" required />
        </Field>
      </div>

      <div>
        <SectionHeading icon={ShieldAlert} title="Behaviour" />
        <div className="mt-3 rounded-2xl border border-line px-5 py-4">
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
      </div>

      {autoProvision && props.roles.length > 0 && (
        <Field label="Role for people added this way">
          <select className={`${fieldClass} h-11 font-medium`} value={roleId} onChange={(event) => setRoleId(event.target.value)}>
            <option value="">Agent</option>
            {props.roles.map((role) => (
              <option key={role.id} value={role.id}>
                {role.name}
              </option>
            ))}
          </select>
        </Field>
      )}
    </FormPage>
  );
}
