# LogaXP Support — landing page

Pre-launch marketing page for LogaXP Support (working name). It is a self-contained project:
its own `package.json`, its own `node_modules`, and nothing shared with the main app in the parent folder.

Stack: Vite, React, TypeScript (strict), Tailwind CSS v4 through `@tailwindcss/vite`.
Fonts (Geist, Geist Mono) are bundled from npm, so the page makes no third-party requests.

## Run it

Always run commands from inside `landing/`, with npm.

```bash
npm install
npm run dev        # dev server on http://localhost:4310
npm run build      # type-check, then build to dist/
npm run preview    # serve the built page on http://localhost:4310
npm run typecheck  # TypeScript only
```

Port 4310 is fixed in `vite.config.ts` (`strictPort`), so the page never takes a port the main app uses.
Vite allows one dev server per project folder; if one is already running elsewhere, use `npm run preview`.

## Early-access form

The form submits through one function, `submitEarlyAccess(email)` in `src/lib/submitEarlyAccess.ts`.

| Variable | Purpose |
|---|---|
| `VITE_EARLY_ACCESS_ENDPOINT` | URL that receives the sign-up as a JSON `POST`: `{ "email": "...", "source": "landing-page" }` |

Copy `.env.example` to `.env.local` and set the variable. It is read at build time, so rebuild after changing it.

Behaviour, by design:

- **Not set:** the form shows "Sign-up is not connected yet" inline and logs a console warning. It never shows a fake success.
- **Set, endpoint answers 2xx:** the form shows success.
- **Set, any other answer, a network failure or a 10 second timeout:** the form shows a clear error and keeps the email in the field.

The endpoint must accept cross-origin `POST` requests with a JSON body from wherever the page is hosted (CORS).

## Where things are

```
src/
  content/      all copy and example data: site.ts, scenario.ts, codeSamples.ts
  components/
    sections/   one file per page section, in page order in App.tsx
    demo/       the self-running product demo (player clock, derived state, phone and desk mock-ups)
    ui/         small primitives: Container, SectionHeading, Tabs, Reveal, Tags, CopyButton, Logo, ThemeToggle
  hooks/        theme, scroll-spy, in-view, media queries, looping card animations
  lib/          submitEarlyAccess, the code-sample tokenizer, cn
  index.css     design tokens for both themes, mapped into Tailwind with @theme
```

To change wording, edit `src/content/`. Components hold no copy of their own beyond labels inside the mock-ups.

## Design rules

- Colours are semantic tokens in `src/index.css`, defined once for light and once for dark. Use the token
  utilities (`bg-surface`, `text-ink-2`, `border-line`, `bg-primary`) rather than raw colours.
- One accent blue. Pale amber is only for "Team only" notes. Red is only for failures.
- The theme follows the operating system until the visitor uses the toggle; the choice is kept in `localStorage`.
- `prefers-reduced-motion` stops every animation: the demo does not auto-play and shows each step complete.

## Honesty rules

The product is pre-launch. Do not add customers, logos, testimonials, usage or uptime numbers, certifications,
awards or prices. Omoshow is an example scenario, not a customer. Timing is explained in the Roadmap section;
keep anything unbuilt described as planned. Endpoint names in the code samples are illustrative and say so.
