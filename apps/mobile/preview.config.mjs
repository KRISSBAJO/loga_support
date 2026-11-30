// Local live mobile preview uses a dedicated API process with this preview's origin.
export default {
  preview: {
    host: process.env.MOBILE_PREVIEW_HOST ?? "127.0.0.1",
    port: Number(process.env.MOBILE_PREVIEW_PORT ?? 4313),
    strictPort: true,
    proxy: { "/v1": { target: process.env.MOBILE_PREVIEW_API ?? "http://127.0.0.1:4314", changeOrigin: false } },
  },
};
