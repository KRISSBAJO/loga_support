import { loadRootEnv, requireEnv } from "@logaxp/db";

// Imported first by every test file. Points the suite at its own database, so
// tests never share rows or queued jobs with a running dev server or worker.
// (A dev worker would otherwise deliver a test's notification before the test
// could, and the test would see nothing to send.)

loadRootEnv();
process.env.DATABASE_OWNER_URL = requireEnv("TEST_DATABASE_OWNER_URL");
process.env.DATABASE_APP_URL = requireEnv("TEST_DATABASE_APP_URL");
