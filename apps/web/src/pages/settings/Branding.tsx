import { ArrowRight, ArrowUpRight, Eye, Image as ImageIcon, ImagePlus, MessageSquareQuote, Palette, Pipette, SendHorizontal, Trash2 } from "lucide-react";
import { Loading } from "../../components/Loading.tsx";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { PageHeading } from "../../components/Rail.tsx";
import { CardHeader, CardSection, FIELD_LABEL, SectionHeading, SETTINGS_CARD, StatusPill } from "../../components/SettingsKit.tsx";
import { api, ApiError, type Brand, type Me } from "../../lib/api.ts";
import { brandVariables, isBrandColor } from "../../lib/brandColor.ts";
import { toast } from "../../lib/toast.tsx";
import { fieldClass, initialsOf, pillButton, primaryPill } from "../../lib/ui.tsx";

const DEFAULT_GREETING = "How can we help?";
// Starting points only: any colour can be typed or picked.
const SWATCHES = ["#c4a7ff", "#0b0d12", "#2563eb", "#0f766e", "#16a34a", "#f59e0b", "#ea580c", "#e11d48"];

/** What the workspace's customers see in its help center and widget. */
export function BrandingSettings({ me, onError }: { me: Me; onError: (caught: unknown) => void }) {
  const [saved, setSaved] = useState<Brand | null>(null);
  const [color, setColor] = useState<string | null>(null);
  const [hex, setHex] = useState("");
  const [greeting, setGreeting] = useState("");
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(
    () =>
      api.adminBranding().then((brand) => {
        setSaved(brand);
        setColor(brand.color);
        setHex(brand.color ?? "");
        setGreeting(brand.greeting ?? "");
      }, onError),
    [onError],
  );
  useEffect(() => {
    void load();
  }, [load]);

  function choose(next: string | null) {
    setColor(next);
    setHex(next ?? "");
  }

  async function save() {
    setBusy(true);
    try {
      await api.saveBranding({ color, greeting: greeting.trim() || null });
      await load();
      toast.success("Branding saved", { detail: "Your help center and widget now use it" });
    } catch (caught) {
      onError(caught);
    } finally {
      setBusy(false);
    }
  }

  async function upload(file: File | undefined) {
    if (!file) return;
    try {
      await toast.promise(api.uploadLogo(file), {
        loading: "Uploading your logo…",
        success: "Logo updated",
        error: (caught) => (caught instanceof ApiError && caught.message ? caught.message : "That image could not be uploaded."),
      });
      await load();
    } catch {
      // The toast has already said why.
    }
  }

  if (!saved) return <Loading />;

  const changed = color !== saved.color || (greeting.trim() || null) !== saved.greeting;
  const hexProblem = hex !== "" && !isBrandColor(hex);

  return (
    <>
      <PageHeading trail={`${me.workspace.name} / Settings`} title="Branding">
        What your customers see in your help center and widget. The desk your team works in keeps its own look.{" "}
        <a href={me.help_center_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 font-medium text-ink underline underline-offset-2">
          Open your help center
          <ArrowUpRight size={13} aria-hidden="true" />
        </a>
      </PageHeading>

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <section className={SETTINGS_CARD}>
          <CardHeader
            icon={Palette}
            title="Your brand"
            description="Your logo, accent colour and opening line, shown to customers wherever they meet you."
            meta={
              changed ? (
                <StatusPill tone="warn" dot>
                  Not saved
                </StatusPill>
              ) : (
                <StatusPill tone="good" dot>
                  Live
                </StatusPill>
              )
            }
          />

          <CardSection>
            <SectionHeading icon={ImageIcon} title="Logo" />
            <div className="mt-4 flex flex-wrap items-center gap-5">
              <span className="grid h-20 w-32 shrink-0 place-items-center rounded-2xl border border-line bg-stage">
                {saved.logo_url ? (
                  <img src={saved.logo_url} alt="Your logo" className="max-h-14 max-w-28 object-contain" />
                ) : (
                  <span className="grid size-11 place-items-center rounded-xl bg-ink text-sm font-semibold text-white">{initialsOf(me.workspace.name)}</span>
                )}
              </span>
              <div className="min-w-0 flex-1 basis-56">
                <div className="flex flex-wrap gap-2">
                  <input
                    ref={fileInput}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(event) => {
                      void upload(event.target.files?.[0]);
                      event.target.value = "";
                    }}
                  />
                  <button className={pillButton} onClick={() => fileInput.current?.click()}>
                    <ImagePlus size={15} aria-hidden="true" />
                    {saved.logo_url ? "Replace logo" : "Upload logo"}
                  </button>
                  {saved.logo_url && (
                    <button
                      className={pillButton}
                      onClick={() =>
                        void api.removeLogo().then(() => {
                          toast.success("Logo removed");
                          return load();
                        }, onError)
                      }
                    >
                      <Trash2 size={14} aria-hidden="true" />
                      Remove
                    </button>
                  )}
                </div>
                <p className="mt-2.5 text-[13px] leading-relaxed text-muted">PNG, JPEG or WebP, up to 512 KB. Without one, your initials are shown.</p>
              </div>
            </div>
          </CardSection>

          <CardSection>
            <SectionHeading icon={Pipette} title="Accent colour" />
            <p className="mt-2 max-w-xl text-[13px] leading-relaxed text-muted">
              Used for buttons and highlights. Text on it is set dark or white automatically, so it always reads.
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-2.5" role="radiogroup" aria-label="Accent colour">
              {SWATCHES.map((swatch) => (
                <button
                  key={swatch}
                  type="button"
                  role="radio"
                  aria-checked={color === swatch}
                  aria-label={swatch}
                  title={swatch}
                  onClick={() => choose(swatch)}
                  className={`size-9 rounded-full border border-black/10 transition-transform hover:scale-105 ${
                    color === swatch ? "ring-2 ring-ink ring-offset-2" : ""
                  }`}
                  style={{ background: swatch }}
                />
              ))}
              <label className="relative grid size-9 cursor-pointer place-items-center overflow-hidden rounded-full border border-dashed border-line-strong text-muted hover:text-ink" title="Pick any colour">
                <span aria-hidden="true">+</span>
                <input
                  type="color"
                  aria-label="Pick any colour"
                  value={color ?? "#c4a7ff"}
                  onChange={(event) => choose(event.target.value.toLowerCase())}
                  className="absolute inset-0 cursor-pointer opacity-0"
                />
              </label>
            </div>
            <div className="mt-5 flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2.5">
                <span className={FIELD_LABEL}>Hex</span>
                <span className="relative">
                  <span
                    className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 rounded-full border border-black/10"
                    style={{ background: color ?? "transparent" }}
                    aria-hidden="true"
                  />
                  <input
                    value={hex}
                    onChange={(event) => {
                      const value = event.target.value.trim().toLowerCase();
                      setHex(value);
                      if (isBrandColor(value)) setColor(value);
                      else if (value === "") setColor(null);
                    }}
                    placeholder="#7c3aed"
                    spellCheck={false}
                    className={`${fieldClass} w-36 pl-8 font-mono text-[13px] text-ink ${hexProblem ? "border-danger" : ""}`}
                  />
                </span>
              </label>
              <button type="button" className="text-[13px] font-medium text-muted underline-offset-2 hover:text-ink hover:underline" onClick={() => choose(null)}>
                Use the default
              </button>
              {hexProblem && <span className="text-[13px] text-danger">Write it like #7c3aed.</span>}
            </div>
          </CardSection>

          <CardSection>
            <SectionHeading icon={MessageSquareQuote} title="Opening line" />
            <label className="mt-3 block text-[13px] text-muted">
              The first thing a customer reads
              <input
                className={`${fieldClass} mt-2 h-12 text-[15px] text-ink`}
                value={greeting}
                onChange={(event) => setGreeting(event.target.value)}
                placeholder={DEFAULT_GREETING}
                maxLength={80}
              />
            </label>
            <p className="mt-2 flex flex-wrap justify-between gap-2 text-xs text-muted">
              <span>Leave it empty to greet a signed-in customer by name.</span>
              <span className="tabular-nums">{greeting.length}/80</span>
            </p>
          </CardSection>

          <footer className="flex flex-wrap items-center justify-between gap-4 border-t border-line px-6 py-4 sm:px-7">
            <span className="text-xs text-muted">{changed ? "You have changes that are not saved." : "Everything here is live."}</span>
            <button className={`${primaryPill} h-10 px-5`} disabled={busy || !changed || hexProblem} onClick={() => void save()}>
              {busy ? "Saving…" : "Save branding"}
            </button>
          </footer>
        </section>

        <Preview name={me.workspace.name} color={color} greeting={greeting.trim() || DEFAULT_GREETING} logoUrl={saved.logo_url} />
      </div>
    </>
  );
}

/** A small help center, dressed in what is on the form right now. */
function Preview(props: { name: string; color: string | null; greeting: string; logoUrl: string | null }) {
  return (
    <aside className="xl:sticky xl:top-0">
      <div className="mb-3 px-1">
        <SectionHeading icon={Eye} title="Live preview" aside={<span className="text-xs text-muted">Updates as you edit</span>} />
      </div>
      <div className="overflow-hidden rounded-3xl border border-line bg-surface shadow-lift" style={brandVariables(props.color) as CSSProperties}>
        <div className="flex items-center gap-2.5 px-4 py-3.5">
          {props.logoUrl ? (
            <img src={props.logoUrl} alt="" className="h-8 w-auto max-w-24 rounded-md object-contain" />
          ) : (
            <span className="grid size-8 place-items-center rounded-lg bg-ink text-[11px] font-semibold text-white">{initialsOf(props.name)}</span>
          )}
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold leading-tight tracking-tight">{props.name}</p>
            <p className="text-[11px] text-muted">Help center</p>
          </div>
        </div>

        <div className="mx-3 rounded-2xl bg-stage px-4 py-5">
          <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">{props.name} / Help center</p>
          <p className="mt-2 break-words text-2xl font-medium leading-[1.1] tracking-[-0.035em]">{props.greeting}</p>
          <div className="mt-4 flex items-center gap-3 rounded-xl bg-primary px-3.5 py-3 text-on-primary">
            <div className="min-w-0 flex-1">
              <p className="font-mono text-[10px] uppercase tracking-[0.14em] opacity-70">We need your reply</p>
              <p className="mt-0.5 truncate text-sm font-semibold">Charged twice for my order</p>
            </div>
            <span className="grid size-7 shrink-0 place-items-center rounded-full bg-on-primary text-primary">
              <ArrowRight size={14} aria-hidden="true" />
            </span>
          </div>
        </div>

        <div className="space-y-3 px-4 py-4">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-primary-soft px-2.5 py-1 text-xs font-medium text-primary-ink">
            <span className="size-1.5 rounded-full bg-primary-ink" aria-hidden="true" />
            Our team is working on it
          </span>
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs font-medium text-primary-ink">Sent securely by {props.name}</span>
            <span className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-sm font-semibold text-on-primary">
              Send request
              <SendHorizontal size={14} aria-hidden="true" />
            </span>
          </div>
        </div>
      </div>
    </aside>
  );
}
