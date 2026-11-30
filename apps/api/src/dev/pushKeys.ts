import { generateVapidKeys } from "@logaxp/db";

// Makes the pair of keys browser push is signed with. Run once for each
// environment and put the three lines in its .env:
//
//   pnpm push:keys
//
// Keep the private key secret. Changing the keys later means every browser
// has to be asked to allow notifications again.

const keys = generateVapidKeys();
console.log("Add these to the environment of the API and the worker:");
console.log("");
console.log(`VAPID_PUBLIC_KEY=${keys.publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${keys.privateKey}`);
console.log("VAPID_SUBJECT=mailto:you@your-domain.example");
