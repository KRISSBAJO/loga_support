import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// Fonts are bundled from npm packages: no request leaves the site for them.
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './index.css';
import { App } from './App';

const root = document.getElementById('root');
if (!root) {
  throw new Error('Root element #root is missing from index.html');
}

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
