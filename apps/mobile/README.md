# LogaSupport mobile

Expo, React Native and TypeScript agent client. Without EXPO_PUBLIC_AGENT_API_ORIGIN it opens a local sample workspace, including the four Home stories. With the variable set, all five tabs use the signed-in workspace.

## Live preview

The browser needs a same-origin API. For local development, use these three processes from the repository with the usual development database running. Commands below use PowerShell.

1. From apps/api, set $env:API_PORT="4314" and $env:WEB_ORIGIN="http://127.0.0.1:4313", then run pnpm start.
2. From apps/mobile, set $env:EXPO_PUBLIC_AGENT_API_ORIGIN="same-origin" and run pnpm exec expo export --platform web --output-dir dist-live.
3. From apps/mobile, run node ../web/node_modules/vite/bin/vite.js preview --config preview.config.mjs --outDir dist-live and open http://127.0.0.1:4313.

## Native devices

Set EXPO_PUBLIC_AGENT_API_ORIGIN to the HTTPS product origin reachable from the phone. Start Metro with pnpm start. For internal distribution, set this variable in the EAS preview environment and use the preview profile in eas.json. The proposed app identifier is com.logaxp.logasupport on both platforms. An installable build requires the correct Expo project and signing setup.

## Workflows

Home highlights assigned requests waiting on the team. Inbox searches the assigned queue. Opening a ticket shows its messages and marks matching Activity entries read. Team notes, threaded notes, teammate mentions and customer replies use distinct composer audiences. Public replies require confirmation. Channels support top-level posts, threads and permission-filtered shared records. Activity opens the referenced conversation. The Account directory includes people, responsibilities, teams and queue leads.

Open channels and threads refresh every six seconds. Inbox and Activity refresh every twenty seconds. Polling pauses in the background. The server owns unread state, permissions and the session cookie. Ticket drafts stay in memory for the signed-in workspace when switching screens or reconnecting. Retrying the same send keeps its idempotency key, including when the server saved a note before the connection dropped. Signing out or closing the app discards the drafts. Newer Activity entries and channel posts are loaded in batches of up to 100. Native SSO and push notifications await their backend flows.

## Verification

Run pnpm typecheck and pnpm test:live from apps/mobile. The integration test uses the API suite’s separate test database and verifies sign-in, an assigned conversation, both message audiences, a mentioned thread, directory access and session revocation. Its cookie jar simulates transport. Verify OS cookie persistence, offline reconnection, keyboards and backgrounding on signed device builds.

## Over-the-air updates

LogaSupport uses the gatherplus/logasupport-mobile Expo project. The Android preview and iOS TestFlight profiles both receive the preview channel. Production builds receive the production channel. Set EXPO_PUBLIC_AGENT_API_ORIGIN to the device-reachable HTTPS API in each EAS environment before building or publishing.

After installing the first update-enabled binary, publish compatible JavaScript and asset changes from apps/mobile with `eas update --channel preview --environment preview --message "Describe the change"`. Test the update on an installed beta. For a production release, use the production channel and environment. The fingerprint runtime policy changes the runtime identity for native changes. Build a new binary for each affected platform when its runtime changes.

### Same-Wi-Fi development

The phone preview for this PC is http://10.0.0.54:4315. Keep the PC awake and use a development account on the same trusted Wi-Fi. This temporary HTTP address is for local testing. The local API remains on loopback. To restart after a reboot:

1. From apps/api, set API_PORT to 4316 and WEB_ORIGIN to http://10.0.0.54:4315, then start the development API.
2. Export the mobile web client with EXPO_PUBLIC_AGENT_API_ORIGIN=same-origin into dist-live.
3. From apps/mobile, set MOBILE_PREVIEW_HOST=10.0.0.54, MOBILE_PREVIEW_PORT=4315, MOBILE_PREVIEW_API=http://127.0.0.1:4316, then run node ../web/node_modules/vite/bin/vite.js preview --config preview.config.mjs --outDir dist-live --bypass-lock.

The native preview EAS environment points to this same Wi-Fi address. The local network exception applies only to that host. A production build requires an HTTPS API origin. A phone outside the LAN will need the public API when the deployment is ready.
