import { Check, Copy } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { BRAND_NAME, BrandMark } from "../lib/brand.tsx";

// The public integration guide, at /docs. Everything here describes what the
// API does today; when a route changes, change it here in the same commit.

const SECTIONS = [
  { id: "overview", title: "Overview" },
  { id: "credentials", title: "Credentials" },
  { id: "create-a-request", title: "Create a request" },
  { id: "verified-context", title: "Verified context" },
  { id: "identity-tokens", title: "Identity tokens" },
  { id: "help-center-link", title: "Open the help center" },
  { id: "widget", title: "Web widget" },
  { id: "mobile", title: "Mobile apps" },
  { id: "queues", title: "Topics and queues" },
  { id: "webhooks", title: "Webhooks" },
  { id: "transaction-counts", title: "Transaction counts" },
  { id: "errors", title: "Errors and limits" },
] as const;

export function Docs() {
  // Typing a workspace address rewrites every example on the page to match.
  const [workspace, setWorkspace] = useState("your-workspace");
  const [active, setActive] = useState<string>(SECTIONS[0].id);
  const slug = workspace.trim().toLowerCase().replace(/[^a-z0-9-]/g, "") || "your-workspace";
  const api = window.location.origin;
  const helpCenter = `${window.location.protocol}//${slug}.help.${window.location.host}`;

  useEffect(() => {
    document.title = `Integration guide · ${BRAND_NAME}`;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((entry) => entry.isIntersecting).sort((x, y) => x.boundingClientRect.top - y.boundingClientRect.top)[0];
        if (visible) setActive(visible.target.id);
      },
      { rootMargin: "-15% 0px -70% 0px" },
    );
    for (const section of SECTIONS) {
      const element = document.getElementById(section.id);
      if (element) observer.observe(element);
    }
    return () => observer.disconnect();
  }, []);

  return (
    <div className="min-h-full bg-surface text-[15px] leading-relaxed">
      <header className="sticky top-0 z-10 border-b border-line bg-surface/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-6 py-3.5">
          <a href="/docs" className="flex items-center gap-3">
            <span className="grid size-9 place-items-center rounded-xl bg-ink text-white">
              <BrandMark className="h-[18px] w-[18px]" />
            </span>
            <span className="font-semibold tracking-tight">
              {BRAND_NAME} <span className="font-normal text-muted">/ Developers</span>
            </span>
          </a>
          <a href="/" className="rounded-full border border-line-strong px-4 py-1.5 text-sm font-medium transition-colors hover:bg-canvas">
            Open the desk
          </a>
        </div>
      </header>

      <div className="mx-auto grid max-w-6xl gap-10 px-6 lg:grid-cols-[13rem_minmax(0,1fr)]">
        <nav aria-label="Guide sections" className="hidden lg:block">
          <ul className="sticky top-20 space-y-0.5 py-10 text-sm">
            {SECTIONS.map((section) => (
              <li key={section.id}>
                <a
                  href={`#${section.id}`}
                  aria-current={active === section.id ? "true" : undefined}
                  className={`block rounded-lg px-3 py-1.5 transition-colors ${
                    active === section.id ? "bg-sunken font-medium text-ink" : "text-muted hover:text-ink"
                  }`}
                >
                  {section.title}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <main className="min-w-0 max-w-3xl pb-24 pt-10">
          <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">Integration guide</p>
          <h1 className="mt-3 text-[2.75rem] font-medium leading-[1.05] tracking-[-0.04em]">Connect your application</h1>
          <p className="mt-4 text-lg leading-relaxed text-muted">
            Send requests from your product with the facts your backend already knows, so an agent sees which order, which payment
            and which version before asking a single question.
          </p>

          <label className="mt-8 flex flex-wrap items-center gap-3 rounded-2xl bg-stage px-5 py-4 text-sm">
            <span className="font-medium">Your workspace address</span>
            <input
              value={workspace}
              onChange={(event) => setWorkspace(event.target.value)}
              aria-describedby="workspace-hint"
              className="h-10 w-48 rounded-xl border border-line bg-surface px-3 font-mono text-[13px]"
              spellCheck={false}
            />
            <span id="workspace-hint" className="text-muted">
              The examples below use it.
            </span>
          </label>

          <Section id="overview" title="Overview">
            <p>There are three ways a customer's request reaches your team. Use any of them, or all three.</p>
            <ul className="mt-4 space-y-3">
              <Item title="Server API">
                Your backend creates the request and attaches the facts it knows. Best for a "Get help with this order" button.
              </Item>
              <Item title="Help center link">
                Your backend signs a short-lived token and sends the customer to your hosted help center, already signed in.
              </Item>
              <Item title="Web widget">One script tag puts the same help center inside your own pages.</Item>
            </ul>
            <Note>
              A fact is shown to an agent as <strong>verified</strong> only when your backend sent it, through the server API or
              inside a signed token. Nothing a browser sends on its own is ever marked verified.
            </Note>
          </Section>

          <Section id="credentials" title="Credentials">
            <p>
              An administrator creates credentials in <strong>Settings → Applications</strong>. Each belongs to one environment,
              sandbox or production, and is shown once.
            </p>
            <Table
              head={["Credential", "Looks like", "Used for"]}
              rows={[
                ["API key", <Code key="k">lxp_sk_sandbox_…</Code>, "Calling the server API from your backend."],
                ["Signing secret", <Code key="s">sig_sandbox_…</Code>, "Signing identity tokens. The identifier goes in the token's header."],
                ["Webhook secret", <Code key="w">whsec_…</Code>, "Checking that a webhook delivery came from us."],
              ]}
            />
            <Note>Keep all three on your server. None of them belongs in a web page or a mobile app.</Note>
          </Section>

          <Section id="create-a-request" title="Create a request">
            <p>
              <Code>POST /v1/tickets</Code> creates a request on behalf of one of your users. Send your API key as a Bearer token
              and an <Code>Idempotency-Key</Code>, so a retry returns the same request instead of creating a second one.
            </p>
            <CodeBlock
              language="bash"
              code={`curl ${api}/v1/tickets \\
  -H "Authorization: Bearer $LOGASUPPORT_API_KEY" \\
  -H "Idempotency-Key: order-48213-help-1" \\
  -H "Content-Type: application/json" \\
  -d '{
    "customer": {
      "external_user_id": "user_1001",
      "email": "amara@example.com",
      "name": "Amara Obi"
    },
    "subject": "Charged twice for my order",
    "body": "My bank shows the payment twice.",
    "category": "payment",
    "context": {
      "booking_reference": "OMS-48213",
      "payment_status": "captured"
    }
  }'`}
            />
            <Table
              head={["Field", "Required", "Notes"]}
              rows={[
                [<Code key="1">customer.external_user_id</Code>, "Yes", "Your own stable ID for the user. This, not the email, is who they are."],
                [<Code key="2">customer.email</Code>, "No", "Where reply notifications go."],
                [<Code key="3">customer.name</Code>, "No", "Shown to agents."],
                [
                  <Code key="3b">customer.organization</Code>,
                  "No",
                  <>
                    The company this user belongs to, as <Code>{`{ "external_id": "cust_77", "name": "Initech" }`}</Code>. Their requests are
                    filed under it in Customers.
                  </>,
                ],
                [<Code key="4">subject</Code>, "Yes", "Up to 300 characters."],
                [<Code key="5">body</Code>, "Yes", "The customer's own words. Plain text, up to 20,000 characters."],
                [<Code key="6">category</Code>, "No", "A topic such as payment. Decides the queue. Lowercase letters, digits and underscores."],
                [<Code key="6p">priority</Code>, "No", "low, normal, high or urgent. Normal when left out. Decides which service target applies, where the workspace has set one for it."],
                [<Code key="7">context</Code>, "No", "Facts your backend vouches for. Only fields you have declared are accepted."],
                [<Code key="8">fields</Code>, "No", "Values for the custom fields set up under Settings → Fields, by their API name. Not shown as verified."],
              ]}
            />
            <p className="mt-5">
              The answer is 201. A retry with the same key and the same body gets the same answer again, with the header{" "}
              <Code>Idempotent-Replayed: true</Code>, and no second request is created.
            </p>
            <CodeBlock
              language="json"
              code={`{
  "id": "0b6f1c7e-3a52-4d0e-9f1a-6f1f6d1b2c3d",
  "reference": "OMO-4F7K2",
  "status": "open",
  "customer_status": "request_received",
  "created_at": "2026-11-28T18:16:04.512Z"
}`}
            />
          </Section>

          <Section id="verified-context" title="Verified context">
            <p>
              Context is a flat set of facts, each a text, number or yes/no value. Declare each field once in{" "}
              <strong>Settings → Applications → Verified context fields</strong>, with its type.
            </p>
            <ul className="mt-4 space-y-3">
              <Item title="Undeclared fields are rejected">
                A request containing a field you have not declared fails with <Code>422</Code>, and the reason appears on the settings
                screen. Nothing unexpected reaches an agent.
              </Item>
              <Item title="A snapshot, not a live link">
                The values are stored with the request and stamped with the time they were captured. Agents are told they may have
                changed since.
              </Item>
            </ul>
          </Section>

          <Section id="identity-tokens" title="Identity tokens">
            <p>
              An identity token tells the help center who the customer is, without them signing in again. Your backend signs a JWT
              with a signing secret, using <Code>HS256</Code>.
            </p>
            <Table
              head={["Where", "Value"]}
              rows={[
                [<><Code>kid</Code> header</>, "The signing secret's identifier, for example sig_sandbox_HxXelBhZ."],
                [<Code key="sub">sub</Code>, "Your stable ID for the user. The same value as customer.external_user_id."],
                [<Code key="jti">jti</Code>, "A unique value per token. Each token works once."],
                [<Code key="exp">exp</Code>, "At most five minutes ahead."],
                [<><Code>email</Code>, <Code>name</Code></>, "Optional."],
                [<Code key="ctx">context</Code>, "Optional. The same declared fields as the server API, carried to the request the customer writes."],
              ]}
            />
            <CodeBlock
              language="js"
              code={`import { SignJWT } from "jose";
import { randomUUID } from "node:crypto";

export async function supportToken(user, order) {
  return new SignJWT({
    email: user.email,
    name: user.name,
    context: { booking_reference: order.reference, payment_status: order.paymentStatus },
  })
    .setProtectedHeader({ alg: "HS256", kid: process.env.LOGASUPPORT_SIGNING_KEY_ID })
    .setSubject(user.id)
    .setJti(randomUUID())
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode(process.env.LOGASUPPORT_SIGNING_SECRET));
}`}
            />
            <Note>Make a new token each time. A token that is replayed, expired, or signed with a revoked secret is refused.</Note>
          </Section>

          <Section id="help-center-link" title="Open the help center">
            <p>
              Send the customer to your help center with the token in the address's fragment. The fragment is never sent to a server
              or written to a log, and the page removes it from the address bar at once.
            </p>
            <CodeBlock language="text" code={`${helpCenter}/start#identity=<token>`} />
            <p className="mt-5">
              A customer who arrives without a token is asked for their email address and sent a one-time sign-in link instead.
            </p>
          </Section>

          <Section id="widget" title="Web widget">
            <p>
              The widget is your help center in a panel on your own pages. Load the script from your help center's address. If you
              give it an identity token, the customer opens it already signed in.
            </p>
            <CodeBlock
              language="html"
              code={`<script>
  window.logaSupportSettings = {
    // Ask your own server for a token for the signed-in user.
    identityToken: () => fetch("/support-token").then((r) => r.text()),
    label: "Help",
  };
</script>
<script src="${helpCenter}/widget.js" async></script>`}
            />
            <Table
              head={["Setting", "Default", "What it does"]}
              rows={[
                [<Code key="1">identityToken</Code>, "none", "A token, or a function returning one. Without it the customer signs in by email."],
                [<Code key="2">label</Code>, "Help", "The text on the button."],
                [<Code key="3">color</Code>, "#0b0d12", "The button's colour."],
                [<Code key="4">position</Code>, "right", "right or left."],
                [<Code key="5">hideLauncher</Code>, "false", "Set true to use your own button and call LogaSupport.open()."],
              ]}
            />
            <p className="mt-5">
              From your own code: <Code>LogaSupport.open()</Code>, <Code>LogaSupport.close()</Code> and <Code>LogaSupport.toggle()</Code>.
              Requests written in the widget are marked as coming through it.
            </p>
            <p className="mt-5">
              By default the widget opens on any site. Under Settings, Widget, you can list the sites it is allowed on; anywhere else it
              will refuse to open. List each address it is on, such as <Code>https://www.example.com</Code>, including the one you test
              from.
            </p>
          </Section>

          <Section id="mobile" title="Mobile apps">
            <p>
              There is no SDK to install. Open the help center link in an in-app browser or a web view, with a fresh identity token
              from your backend each time.
            </p>
            <ul className="mt-4 space-y-3">
              <Item title="Get the token from your server">Never sign tokens inside the app: the signing secret would ship with it.</Item>
              <Item title="Allow file choosing">
                Customers can attach photos and PDFs, so the web view needs permission to open the file picker.
              </Item>
              <Item title="Let it keep its session">
                The help center keeps the customer signed in with a cookie for 14 days. A web view that clears its storage asks for a
                new token on each open, which also works.
              </Item>
            </ul>
          </Section>

          <Section id="queues" title="Topics and queues">
            <p>
              The <Code>category</Code> you send decides which team queue a request lands in. An administrator lists the topics for
              each queue in <strong>Settings → Queues</strong>; a request whose topic no queue lists goes to the catch-all queue.
            </p>
            <Note>
              Topics are matched exactly, so agree the list with whoever sets up the queues. Requests written in the help center or
              the widget carry no topic and go to the catch-all queue.
            </Note>
          </Section>

          <Section id="webhooks" title="Webhooks">
            <p>
              A webhook tells your own systems when something happens to a request. An administrator adds an address in{" "}
              <strong>Settings → Webhooks</strong> and chooses the events it should hear about.
            </p>
            <Table
              head={["Event", "Sent when"]}
              rows={[
                [<Code key="1">ticket.created</Code>, "A customer or your application opened a request."],
                [<Code key="2">ticket.customer_replied</Code>, "The customer added a message, from the help center, the widget or by email."],
                [<Code key="3">ticket.reply_sent</Code>, "An agent replied to the customer. Internal notes are never sent."],
                [<Code key="4">ticket.assigned</Code>, "The request was given to a teammate or moved to another queue."],
                [<Code key="5">ticket.resolved</Code>, "An agent marked the request resolved."],
                [<Code key="6">ticket.reopened</Code>, "The customer replied to a resolved request."],
              ]}
            />
            <p className="mt-5">
              Each delivery is a POST with a JSON body. The ticket is described as it is at the moment of sending; reply events also
              carry the message.
            </p>
            <CodeBlock
              language="json"
              code={`{
  "id": "3d0f6a1e-8a7b-4c59-9f0e-2b1c7d5e4f6a",
  "type": "ticket.reply_sent",
  "created_at": "2026-11-28T18:16:42.120Z",
  "data": {
    "ticket": {
      "id": "0b6f1c7e-3a52-4d0e-9f1a-6f1f6d1b2c3d",
      "reference": "OMO-4F7K2",
      "subject": "Charged twice for my order",
      "status": "open",
      "waiting_on": "customer",
      "category": "payment",
      "queue": { "id": "…", "name": "Payments" },
      "assignee": { "id": "…", "name": "Tunde" },
      "customer": { "external_user_id": "user_1001", "name": "Amara Obi", "email": "amara@example.com" },
      "fields": { "priority": "High", "order_number": "OMS-48213" }
    },
    "message": { "id": "…", "from": "agent", "body": "I can see one completed payment…", "redacted": false }
  }
}`}
            />
            <h3 className="mt-8 text-lg font-medium tracking-tight">Check the signature</h3>
            <p className="mt-2">
              Every delivery carries a <Code>LogaSupport-Signature</Code> header: <Code>t=&lt;unix time&gt;,v1=&lt;signature&gt;</Code>.
              The signature is the HMAC-SHA256, in hex, of the timestamp, a full stop and the exact body you received, keyed with
              your webhook secret. Reject a delivery whose timestamp is more than five minutes old.
            </p>
            <CodeBlock
              language="js"
              code={`import { createHmac, timingSafeEqual } from "node:crypto";

// rawBody must be the bytes you received, before any JSON parsing.
export function isFromLogaSupport(rawBody, header, secret) {
  const parts = Object.fromEntries(header.split(",").map((part) => part.split("=")));
  const timestamp = Number(parts.t);
  if (!parts.v1 || Math.abs(Date.now() / 1000 - timestamp) > 300) return false;

  const expected = createHmac("sha256", secret).update(\`\${timestamp}.\${rawBody}\`).digest();
  const given = Buffer.from(parts.v1, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}`}
            />
            <ul className="mt-5 space-y-3">
              <Item title="Answer quickly">
                Reply with any 2xx status within 10 seconds. Do the real work afterwards.
              </Item>
              <Item title="Expect retries">
                Anything else is tried again, eight times over about an hour and a half. Use the delivery's <Code>id</Code> to ignore
                one you have already handled.
              </Item>
              <Item title="Public https only">
                The address must be https and reachable from the internet. Redirects are not followed.
              </Item>
            </ul>
          </Section>

          <Section id="transaction-counts" title="Transaction counts">
            <p>
              Optional. Tell us how many transactions your product handled each day, and <strong>Reports</strong> shows support
              requests per 1,000 transactions: whether support is growing faster than the product is. What counts as a transaction
              is yours to decide, such as an order, a booking or a payment.
            </p>
            <CodeBlock
              language="bash"
              code={`curl -X PUT ${api}/v1/transactions \\
  -H "Authorization: Bearer $LOGASUPPORT_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{ "day": "2026-11-29", "count": 18240 }'`}
            />
            <ul className="mt-4 space-y-3">
              <Item title="One number for each day">
                The answer is <Code>204</Code>. Sending a day again replaces its number, so a nightly job can safely resend.
              </Item>
              <Item title="Days are your workspace's days">
                Use the date in the time zone set under Settings → Service targets, which is how reports count days.
              </Item>
              <Item title="Kept apart by environment">
                A sandbox key reports sandbox volume and a production key production volume. They are never added together.
              </Item>
            </ul>
          </Section>

          <Section id="errors" title="Errors and limits">
            <p>Every error has the same shape, with a code your program can read and a message a person can.</p>
            <CodeBlock
              language="json"
              code={`{
  "error": {
    "code": "idempotency_key_required",
    "message": "Send an Idempotency-Key header so a retried request returns the same ticket."
  }
}`}
            />
            <Table
              head={["Status", "Meaning"]}
              rows={[
                ["400", "The request is not valid. details lists each field and why."],
                ["401", "The API key or token is missing, wrong or revoked."],
                ["409", "The original request with this Idempotency-Key has not finished yet. Try again shortly."],
                ["422", "Understood but refused: an undeclared context field, a wrong value type, or a reused Idempotency-Key with a different body."],
                ["429", "Too many requests. Creating requests is limited to 120 a minute; wait and retry."],
              ]}
            />
            <p className="mt-5">
              The latest failure from each environment, with its reason, is shown under <strong>Settings → Applications</strong>, so
              you can see why a call was refused without reading logs.
            </p>
          </Section>
        </main>
      </div>
    </div>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-24 border-t border-line pt-12 [&:first-of-type]:mt-12 [&:not(:first-of-type)]:mt-14">
      <h2 className="mb-4 text-[1.75rem] font-medium leading-tight tracking-[-0.03em]">{title}</h2>
      <div className="text-ink/80">{children}</div>
    </section>
  );
}

function Item({ title, children }: { title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="mt-[0.6rem] size-1.5 shrink-0 rounded-full bg-primary-ink" aria-hidden="true" />
      <span>
        <strong className="font-semibold text-ink">{title}.</strong> {children}
      </span>
    </li>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <p className="mt-5 rounded-2xl bg-primary-soft px-5 py-4 text-primary-ink">{children}</p>;
}

function Code({ children }: { children: ReactNode }) {
  return <code className="rounded-md bg-sunken px-1.5 py-0.5 font-mono text-[13px] text-ink">{children}</code>;
}

function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="quiet-scroll mt-5 overflow-x-auto rounded-2xl border border-line">
      <table className="w-full text-left text-sm">
        <thead className="bg-canvas text-xs text-muted">
          <tr>
            {head.map((label) => (
              <th key={label} className="whitespace-nowrap px-4 py-2.5 font-medium">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index} className="border-t border-line align-top">
              {row.map((cell, column) => (
                <td key={column} className={`px-4 py-3 ${column === 0 ? "whitespace-nowrap text-ink" : ""}`}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CodeBlock({ code, language }: { code: string; language: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-5 overflow-hidden rounded-2xl bg-ink text-[#e8eaee]">
      <div className="flex items-center justify-between border-b border-white/10 px-4 py-2">
        <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-white/50">{language}</span>
        <button
          type="button"
          onClick={() =>
            void navigator.clipboard.writeText(code).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            })
          }
          className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-white/70 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-white"
        >
          {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="quiet-scroll overflow-x-auto px-4 py-4 font-mono text-[13px] leading-relaxed">
        <code>{code}</code>
      </pre>
    </div>
  );
}
