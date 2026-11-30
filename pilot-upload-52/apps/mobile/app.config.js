module.exports = ({config}) => {
  const origin = process.env.EXPO_PUBLIC_AGENT_API_ORIGIN;
  const sharedRelease = ["testflight", "production"].includes(process.env.EAS_BUILD_PROFILE);
  if (sharedRelease) {
    let endpoint;
    try { endpoint = new URL(origin); } catch {}
    if (!endpoint || endpoint.protocol !== "https:" || endpoint.username || endpoint.password ||
        endpoint.pathname !== "/" || endpoint.search || endpoint.hash ||
        !endpoint.hostname.includes(".") || /^(?:\d+\.){3}\d+$/.test(endpoint.hostname) ||
        /\.(?:local|localhost|internal|test|example)$/.test(endpoint.hostname)) {
      throw new Error("Shared iOS beta and production releases require a public HTTPS API hostname.");
    }
  }
  if (origin !== "http://10.0.0.54:4315") return config;
  return {...config, plugins: [...(config.plugins ?? []), ["./plugins/withPreviewLan", {host: "10.0.0.54"}]]};
};
