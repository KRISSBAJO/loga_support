import { connect } from "node:net";
import type { Scanner } from "./scanAttachment.ts";

// The real scanner: ClamAV. The worker sends each uploaded file to a clamd
// daemon over TCP and acts on its verdict. clamd's signatures are kept current
// by freshclam, which runs beside it (see docker-compose.yml).
//
// The rule this file exists to keep: a file is "clean" only when clamd itself
// said so. Anything else - no connection, a timeout, a reply cut short, an
// error from the engine - is a failure, never a verdict. The caller leaves the
// file blocked and tries again.

export interface ClamavOptions {
  host: string;
  port: number;
  /** How long one whole exchange with clamd may take. */
  timeoutMs?: number;
}

/** The scanner could not give a verdict. The file stays blocked and the scan is retried. */
export class ScannerUnavailableError extends Error {
  constructor(reason: string) {
    super(`The antivirus scanner could not give a verdict: ${reason}`);
    this.name = "ScannerUnavailableError";
  }
}

const CHUNK_BYTES = 64 * 1024;

/**
 * One command to clamd, one reply back. Uses the "z" form of the protocol:
 * the command and the reply both end with a zero byte.
 */
function exchange(options: ClamavOptions, command: string, data?: Buffer): Promise<string> {
  const timeoutMs = options.timeoutMs ?? 60_000;
  return new Promise((resolve, reject) => {
    const socket = connect({ host: options.host, port: options.port });
    const received: Buffer[] = [];
    let settled = false;
    const finish = (error: Error | null, reply?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error);
      else resolve(reply!);
    };
    const timer = setTimeout(() => finish(new ScannerUnavailableError(`no answer within ${timeoutMs / 1000} seconds`)), timeoutMs);

    socket.on("error", (error) => finish(new ScannerUnavailableError(error.message || "connection failed")));
    socket.on("data", (chunk: Buffer) => {
      received.push(chunk);
      const all = Buffer.concat(received);
      const end = all.indexOf(0);
      if (end !== -1) finish(null, all.subarray(0, end).toString("utf8").trim());
    });
    // Closed before a complete reply: clamd went away mid-scan.
    socket.on("close", () => finish(new ScannerUnavailableError("the connection closed before a verdict arrived")));

    socket.on("connect", () => {
      socket.write(`z${command}\0`);
      if (!data) return;
      // INSTREAM: the file in chunks, each led by its length, then a zero length to end.
      for (let offset = 0; offset < data.length; offset += CHUNK_BYTES) {
        const chunk = data.subarray(offset, offset + CHUNK_BYTES);
        const size = Buffer.alloc(4);
        size.writeUInt32BE(chunk.length);
        socket.write(size);
        socket.write(chunk);
      }
      socket.write(Buffer.alloc(4));
    });
  });
}

export interface ClamavScanner extends Scanner {
  /** The engine and signature version, for the worker's start-up line. Throws if clamd is not answering. */
  version(): Promise<string>;
}

export function clamavScanner(options: ClamavOptions): ClamavScanner {
  return {
    async scan(data) {
      const reply = await exchange(options, "INSTREAM", data);
      // The only two replies that are a verdict. Everything else is a failure.
      if (reply === "stream: OK") return "clean";
      if (/^stream: .+ FOUND$/.test(reply)) return "infected";
      // For example "INSTREAM size limit exceeded. ERROR": not scanned, so not clean.
      throw new ScannerUnavailableError(reply.slice(0, 200) || "an empty reply");
    },
    async version() {
      return exchange({ ...options, timeoutMs: Math.min(options.timeoutMs ?? 60_000, 10_000) }, "VERSION");
    },
  };
}
