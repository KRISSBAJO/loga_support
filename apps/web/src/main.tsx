import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { Docs } from "./docs/Docs.tsx";
import "./index.css";
import { OpsApp } from "./ops/OpsApp.tsx";
import { Toaster } from "./lib/toast.tsx";
import { Invite } from "./pages/Invite.tsx";
import { SignInLink } from "./pages/SignInLink.tsx";
import { PortalApp } from "./portal/PortalApp.tsx";
import { Signup } from "./signup/Signup.tsx";
import { Verify } from "./signup/Verify.tsx";

// One build serves two surfaces. A hostname of the form
// <workspace>.help.<domain> is that workspace's customer help center;
// anything else is the agent desk.
// and <workspace>.team.<domain> is its employee portal.
const label = window.location.hostname.split(".")[1];
const isPortal = label === "help" || label === "team";
if (isPortal) document.title = label === "team" ? "Employee portal" : "Help center";

// Registration lives on the app's own host, beside the agent desk.
function screen() {
  if (isPortal) return <PortalApp />;
  if (window.location.pathname === "/signup") return <Signup />;
  if (window.location.pathname === "/signup/verify") return <Verify />;
  if (window.location.pathname === "/sign-in") return <SignInLink />;
  if (window.location.pathname === "/invite") return <Invite />;
  if (window.location.pathname === "/ops") return <OpsApp />;
  if (window.location.pathname === "/docs") return <Docs />;
  return <App />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {screen()}
    <Toaster />
  </StrictMode>,
);
