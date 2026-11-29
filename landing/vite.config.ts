import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Port 4310 is fixed so the landing page never collides with the main app's dev servers.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { port: 4310, strictPort: true },
  preview: { port: 4310, strictPort: true },
});
