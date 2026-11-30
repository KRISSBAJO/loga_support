const fs = require("node:fs/promises");
const path = require("node:path");
const { AndroidConfig, withAndroidManifest, withDangerousMod, withInfoPlist } = require("expo/config-plugins");

// The preview API uses the development PC on the tester's local Wi-Fi.
module.exports = function withPreviewLan(config, { host }) {
  config = withInfoPlist(config, config => {
    const info = config.modResults;
    info.NSLocalNetworkUsageDescription = "Connect to your LogaSupport development workspace on this Wi-Fi network.";
    const ats = info.NSAppTransportSecurity ?? {};
    info.NSAppTransportSecurity = {
      ...ats,
      NSExceptionDomains: { ...ats.NSExceptionDomains, [host]: { NSExceptionAllowsInsecureHTTPLoads: true } },
    };
    return config;
  });
  config = withAndroidManifest(config, config => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(config.modResults);
    app.$["android:networkSecurityConfig"] = "@xml/logasupport_preview_network";
    return config;
  });
  return withDangerousMod(config, ["android", async config => {
    const res = path.join(config.modRequest.platformProjectRoot, "app/src/main/res/xml");
    await fs.mkdir(res, { recursive: true });
    await fs.writeFile(path.join(res, "logasupport_preview_network.xml"),
      '<network-security-config><base-config cleartextTrafficPermitted="false"/><domain-config cleartextTrafficPermitted="true"><domain>' + host + '</domain></domain-config></network-security-config>');
    return config;
  }]);
};
