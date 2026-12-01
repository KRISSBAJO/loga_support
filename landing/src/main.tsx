import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// Fonts are bundled from npm packages: no request leaves the site for them.
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './index.css';
import { App } from './App';
import { DemoPage } from './components/demo/DemoPage';

import { deskUrl } from './hooks/useDeskSession';

// A link to a place in the desk (a request, an alert, a thread, a page of it)
// that arrived at the home page's address instead: from an email, a
// notification, Slack, or an older link. Send it on to the desk, as it was.
const DESK_PARAMS = ['ticket', 'alert', 'incident', 'channel', 'thread', 'screen', 'desk', 'signin', 'sso_error', 'billing'];
const asked = new URLSearchParams(window.location.search);
const forDesk = window.location.pathname.replace(/\/$/, '') === '' && DESK_PARAMS.some((name) => asked.has(name));
if (forDesk) window.location.replace(`${deskUrl}${window.location.search}${window.location.hash}`);

const root = document.getElementById('root');
if (!root) {
  throw new Error('Root element #root is missing from index.html');
}

if (!forDesk) createRoot(root).render(
  <StrictMode>
    {/* "View demo" is a page of its own; everything else is the home page. */}
    {window.location.pathname.replace(/\/$/, '') === '/demo' ? <DemoPage /> : <App />}
  </StrictMode>,
);
