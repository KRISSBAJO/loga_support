import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { attachmentStorageKey, createPool, loadRootEnv, requireEnv, type ObjectStore, type Pool } from "@logaxp/db";
import { clamavScanner, ScannerUnavailableError } from "../../worker/src/clamav.ts";
import { scanAttachment, type Scanner } from "../../worker/src/scanAttachment.ts";
import { loadConfig, type Config } from "../src/config.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// The antivirus scanner. Three things are proved here:
//   1. the worker speaks clamd's protocol and never mistakes a failure for "clean";
//   2. a file stays blocked while its scan is pending or failing, and a retry finishes the job;
//   3. against a real ClamAV, when one is running: a clean file passes and the
//      standard antivirus test file is caught. (`pnpm scanner:up` starts one.)

loadRootEnv();

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(64)]);
// The EICAR test file: 68 harmless characters every antivirus agrees to flag.
// Put together here, in memory, so no file on disk ever holds it.
const EICAR = Buffer.from(["X5O!P%@AP[4\\PZX54(P^)7CC)7}$", "EICAR-STANDARD-ANTIVIRUS-TEST-FILE", "!$H+H*"].join(""), "latin1");

// --- A pretend clamd --------------------------------------------------------------------

type Behaviour = (socket: Socket, file: Buffer) => void;
const reply = (text: string): Behaviour => (socket) => socket.end(`${text}\0`);

/** Speaks just enough of clamd's INSTREAM protocol to check what the worker sends, then answers as told. */
async function pretendClamd(behave: Behaviour): Promise<{ port: number; received: Buffer[]; close: () => Promise<void> }> {
  const received: Buffer[] = [];
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
    let buffered = Buffer.alloc(0);
    let command: string | null = null;
    const chunks: Buffer[] = [];
    socket.on("data", (data: Buffer) => {
      buffered = Buffer.concat([buffered, data]);
      if (command === null) {
        const end = buffered.indexOf(0);
        if (end === -1) return;
        command = buffered.subarray(0, end).toString();
        buffered = buffered.subarray(end + 1);
        if (command === "zVERSION") return void socket.end("ClamAV 1.4.0/27000/pretend\0");
        assert.equal(command, "zINSTREAM");
      }
      while (buffered.length >= 4) {
        const size = buffered.readUInt32BE(0);
        if (size === 0) {
          const file = Buffer.concat(chunks);
          received.push(file);
          return behave(socket, file);
        }
        if (buffered.length < 4 + size) return;
        chunks.push(buffered.subarray(4, 4 + size));
        buffered = buffered.subarray(4 + size);
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as AddressInfo).port,
    received,
    close: () =>
      new Promise((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

const scannerAt = (port: number, timeoutMs = 2_000) => clamavScanner({ host: "127.0.0.1", port, timeoutMs });

describe("talking to clamd", () => {
  test("a file is sent whole, in chunks, and clamd's two verdicts are understood", async () => {
    const big = randomBytes(300_000);
    const clean = await pretendClamd(reply("stream: OK"));
    assert.equal(await scannerAt(clean.port).scan(big), "clean");
    assert.ok(clean.received[0]!.equals(big), "every byte arrived, in order");
    assert.equal(await scannerAt(clean.port).scan(Buffer.alloc(0)), "clean", "an empty file is still asked about");
    assert.match(await scannerAt(clean.port).version(), /^ClamAV /);
    await clean.close();

    const infected = await pretendClamd(reply("stream: Win.Test.EICAR_HDB-1 FOUND"));
    assert.equal(await scannerAt(infected.port).scan(PNG), "infected");
    await infected.close();
  });

  test("anything that is not a verdict is a failure, never 'clean'", async () => {
    const failures: [string, Behaviour][] = [
      ["an error from the engine", reply("INSTREAM size limit exceeded. ERROR")],
      ["an empty reply", reply("")],
      ["a reply cut short", (socket) => socket.end("stream: O")],
      ["the connection dropping mid-scan", (socket) => socket.destroy()],
      ["text that merely contains OK", reply("stream: NOT OK really")],
    ];
    for (const [what, behave] of failures) {
      const clamd = await pretendClamd(behave);
      await assert.rejects(scannerAt(clamd.port).scan(PNG), ScannerUnavailableError, what);
      await clamd.close();
    }

    // No answer at all: given up on after the time allowed.
    const silent = await pretendClamd(() => undefined);
    const started = Date.now();
    await assert.rejects(scannerAt(silent.port, 300).scan(PNG), /no answer within/);
    assert.ok(Date.now() - started < 2_000);
    await silent.close();

    // Nothing listening.
    const gone = await pretendClamd(reply("stream: OK"));
    await gone.close();
    await assert.rejects(scannerAt(gone.port).scan(PNG), ScannerUnavailableError);
    await assert.rejects(scannerAt(gone.port).version(), ScannerUnavailableError);
  });
});

// --- Files stay blocked until there is a verdict ------------------------------------------

interface Fixture extends Provisioned {
  agent: string;
}
let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;
// Files are held in memory, not on disk: desktop antivirus on a developer's
// machine removes the EICAR test file the moment it is written to a folder.
class MemoryStore implements ObjectStore {
  private readonly files = new Map<string, Buffer>();
  async put(key: string, data: Buffer) {
    if (this.files.has(key)) throw new Error("already stored");
    this.files.set(key, Buffer.from(data));
  }
  async get(key: string) {
    const data = this.files.get(key);
    if (!data) throw new Error("not found");
    return data;
  }
  async delete(key: string) {
    this.files.delete(key);
  }
}
const store = new MemoryStore();
let a: Fixture;
let filesHost: string;

const get = (url: string) => app.inject({ url, headers: { cookie: a.agent } });
const upload = async (data: Buffer, filename = "file.png"): Promise<string> => {
  const sent = await app.inject({
    method: "POST",
    url: `/v1/agent/attachments?filename=${filename}`,
    headers: { cookie: a.agent, "content-type": "application/octet-stream" },
    payload: data,
  });
  assert.equal(sent.statusCode, 201, sent.body);
  return sent.json().id;
};
const link = (id: string) => get(`/v1/agent/attachments/${id}/link`);
const statusOf = async (id: string) =>
  (await ownerPool.query<{ scan_status: string }>("SELECT scan_status FROM attachments WHERE id = $1", [id])).rows[0]!.scan_status;
const scanWith = (scanner: Scanner, id: string, using: ObjectStore = store) =>
  scanAttachment(appPool, using, scanner, { workspaceId: a.workspaceId, attachmentId: id });
async function fetched(id: string) {
  const { url } = (await link(id)).json();
  const parsed = new URL(url);
  return app.inject({ url: parsed.pathname + parsed.search, headers: { host: filesHost } });
}

before(async () => {
  config = {
    ...loadConfig(),
    rateLimits: { global: 100_000, signIn: 100_000, createTicket: 100_000, portalSignIn: 100_000, upload: 100_000, signup: 100_000, ai: 100_000 },
  };
  filesHost = new URL(config.attachmentsBaseUrl).host;
  ownerPool = createPool(requireEnv("DATABASE_OWNER_URL"));
  appPool = createPool(requireEnv("DATABASE_APP_URL"));
  app = await buildApp(appPool, config, { store });

  const suffix = randomBytes(4).toString("hex");
  const slug = `scan-${suffix}`;
  const email = `agent-${suffix}@scan.test`;
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: "Scan",
    ticketPrefix: "SCN",
    staff: [{ email, displayName: "Agent", role: "agent", password: PASSWORD }],
    application: { name: "App", slug: "app", contextFields: [] },
    sandboxApiKey: `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`,
    secretsKey: requireEnv("SECRETS_KEY"),
  });
  const signIn = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: slug, email, password: PASSWORD } });
  assert.equal(signIn.statusCode, 204, signIn.body);
  a = { ...provisioned, agent: `lxp_staff=${signIn.cookies.find((cookie) => cookie.name === "lxp_staff")!.value}` };
});

after(async () => {
  await app.close();
  await appPool.end();
  await ownerPool.end();
});

describe("a file is blocked until the scanner has answered", () => {
  test("while the scan is pending, and each time the scanner fails, it cannot be downloaded; a retry then releases it", async () => {
    const id = await upload(PNG);
    const blocked = async (when: string) => {
      const refused = await link(id);
      assert.equal(refused.statusCode, 409, when);
      assert.equal(refused.json().error.code, "attachment_not_ready", when);
      assert.equal(await statusOf(id), "pending", when);
      // A link made by other means is refused too: the check is made again at download.
      assert.ok(await store.get(attachmentStorageKey(a.workspaceId, id)), "the file itself is kept for the retry");
    };
    await blocked("before any scan");

    // The scanner is down.
    const down = await pretendClamd(reply("stream: OK"));
    await down.close();
    await assert.rejects(scanWith(scannerAt(down.port), id), ScannerUnavailableError);
    await blocked("scanner unreachable");

    // The scanner is interrupted partway through the file.
    const interrupted = await pretendClamd((socket) => socket.destroy());
    await assert.rejects(scanWith(scannerAt(interrupted.port), id), ScannerUnavailableError);
    await interrupted.close();
    await blocked("scan interrupted");

    // The scanner answers with an error.
    const erroring = await pretendClamd(reply("Can't allocate memory ERROR"));
    await assert.rejects(scanWith(scannerAt(erroring.port), id), ScannerUnavailableError);
    await erroring.close();
    await blocked("scanner error");

    // Storage cannot be read: also a failure, also still blocked.
    const unreadable: ObjectStore = { get: () => Promise.reject(new Error("storage is unreachable")), put: store.put.bind(store), delete: store.delete.bind(store) };
    await assert.rejects(scanWith(scannerAt(down.port), id, unreadable), /storage is unreachable/);
    await blocked("storage unreadable");

    // The retry, with the scanner back: released, and the file is what was uploaded.
    const back = await pretendClamd(reply("stream: OK"));
    assert.equal(await scanWith(scannerAt(back.port), id), "clean");
    assert.ok(back.received[0]!.equals(PNG), "the scanner was given the stored file");
    const file = await fetched(id);
    assert.equal(file.statusCode, 200);
    assert.ok(file.rawPayload.equals(PNG));
    // A second run of the same job changes nothing.
    assert.equal(await scanWith(scannerAt(back.port), id), "skipped");
    await back.close();
  });

  test("a quarantine interrupted before the bytes were removed is finished by the retry", async () => {
    const id = await upload(PNG, "bad.png");
    const key = attachmentStorageKey(a.workspaceId, id);
    const infected = await pretendClamd(reply("stream: Test.Signature FOUND"));
    // The verdict is recorded, then the worker dies before deleting the file.
    const dying: ObjectStore = { get: store.get.bind(store), put: store.put.bind(store), delete: () => Promise.reject(new Error("worker stopped")) };
    await assert.rejects(scanWith(scannerAt(infected.port), id, dying), /worker stopped/);
    assert.equal(await statusOf(id), "quarantined");
    assert.equal((await link(id)).statusCode, 403, "already blocked, whatever happens next");
    assert.ok(await store.get(key), "the bytes are still there");

    // The queue runs the job again.
    assert.equal(await scanWith(scannerAt(infected.port), id), "skipped");
    await assert.rejects(store.get(key), "and now they are gone");
    assert.equal(infected.received.length, 1, "it was not scanned a second time");
    await infected.close();
  });
});

// --- The real engine ----------------------------------------------------------------------

const real = clamavScanner({
  host: process.env.CLAMAV_HOST ?? "127.0.0.1",
  port: Number(process.env.CLAMAV_PORT ?? 3310),
  timeoutMs: 60_000,
});
const realVersion = await real.version().catch(() => null);

describe("with a real ClamAV", { skip: realVersion ? false : "no ClamAV is answering (pnpm scanner:up)" }, () => {
  test("it has virus signatures loaded", () => {
    // "ClamAV <engine>/<signature version>/<signature date>"
    assert.match(realVersion!, /^ClamAV \d+\.\d+\.\d+\/\d+\//);
  });

  test("a clean file is released and downloads intact", async () => {
    const id = await upload(PNG);
    assert.equal(await scanWith(real, id), "clean");
    const file = await fetched(id);
    assert.equal(file.statusCode, 200);
    assert.ok(file.rawPayload.equals(PNG));
  });

  test("the EICAR test file is quarantined, cannot be downloaded, and its bytes are destroyed", async () => {
    const id = await upload(EICAR, "eicar.txt");
    assert.equal(await scanWith(real, id), "quarantined");
    const refused = await link(id);
    assert.equal(refused.statusCode, 403);
    assert.equal(refused.json().error.code, "attachment_quarantined");
    await assert.rejects(store.get(attachmentStorageKey(a.workspaceId, id)));
  });

  test("it also finds the test file inside a larger file, and passes a large clean one", async () => {
    assert.equal(await real.scan(Buffer.concat([EICAR, Buffer.from("\r\n")])), "infected");
    assert.equal(await real.scan(randomBytes(9 * 1024 * 1024)), "clean");
  });
});
