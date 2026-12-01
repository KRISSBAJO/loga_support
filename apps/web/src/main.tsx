import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./index.css";
import { OpsApp } from "./ops/OpsApp.tsx";
import { Toaster } from "./lib/toast.tsx";
import { DemoEntry } from "./pages/DemoEntry.tsx";
import { Invite } from "./pages/Invite.tsx";
import { SignInLink } from "./pages/SignInLink.tsx";
import { Signup } from "./signup/Signup.tsx";
import { decideSurface } from "./surface.ts";
import { Verify } from "./signup/Verify.tsx";

// One build serves the agent desk, the customer help center and the employee
// portal. The address decides which (see surface.ts), and the portal's pages
// are loaded only after it has, because they read the answer as they load.
const where = await decideSurface();
const isPortal = where !== "desk";
if (isPortal) document.title = where === "team" ? "Employee portal" : "Help center";
const PortalApp = isPortal ? (await import("./portal/PortalApp.tsx")).PortalApp : null;
// The docs carry every page's words, so they are loaded only when someone opens them.
const onDocs = !isPortal && /^\/docs(\/|$)/.test(window.location.pathname);
const Docs = onDocs ? (await import("./docs/Docs.tsx")).Docs : null;

// Registration lives on the app's own host, beside the agent desk.
function screen() {
  if (PortalApp) return <PortalApp />;
  if (["/demo", "/desk/demo"].includes(window.location.pathname)) return <DemoEntry />;
  if (window.location.pathname === "/signup") return <Signup />;
  if (window.location.pathname === "/signup/verify") return <Verify />;
  if (window.location.pathname === "/sign-in") return <SignInLink />;
  if (window.location.pathname === "/invite") return <Invite />;
  if (window.location.pathname === "/ops") return <OpsApp />;
  if (Docs) return <Docs />;
  return <App />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {screen()}
    <Toaster />
  </StrictMode>,
);
