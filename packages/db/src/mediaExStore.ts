import { createHash } from "node:crypto";
import type { ObjectStore } from "./objectStore.ts";

export class MediaExStore implements ObjectStore {
  private readonly base: URL;

  constructor(origin: string, private readonly token: string, bucket: string, private readonly legacy: ObjectStore) {
    const url = new URL(origin);
    if (url.protocol !== "https:" || url.username || url.password || !token || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) {
      throw new Error("Invalid MediaEX attachment configuration");
    }
    this.base = new URL("/api/v1/buckets/" + bucket + "/", url.origin);
  }

  private async request(method: string, resource: string, params: Record<string,string>, body?: Buffer, createOnly = false) {
    const url = new URL(resource, this.base);
    url.search = new URLSearchParams(params).toString();
    return fetch(url, { method, redirect: "error", signal: AbortSignal.timeout(120000),
      headers: { authorization: "Bearer " + this.token, ...(createOnly ? {"if-none-match":"*"} : {}) },
      body: body ? new Uint8Array(body) : undefined });
  }

  private async checked(response: Response) {
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("MediaEX attachment request failed (HTTP " + response.status + ")");
    }
    return response;
  }

  async put(key: string, bytes: Buffer) {
    if (bytes.length <= 8 * 1024 * 1024) {
      const response = await this.checked(await this.request("PUT", "objects", {key}, bytes, true));
      await response.body?.cancel();
      return;
    }
    const start = await this.checked(await this.request("POST", "uploads", {key, size:String(bytes.length)}, undefined, true));
    const {uploadId, partSize} = await start.json() as {uploadId:string;partSize:number};
    if (!uploadId || !Number.isSafeInteger(partSize) || partSize < 1) throw new Error("Invalid multipart response");
    try {
      for (let offset=0, part=1; offset<bytes.length; offset+=partSize,part++) {
        const data=bytes.subarray(offset,offset+partSize);
        const sha256=createHash("sha256").update(data).digest("hex");
        const sent=await this.checked(await this.request("PUT","uploads",{uploadId,part:String(part),sha256},data));
        await sent.body?.cancel();
      }
      const done=await this.checked(await this.request("POST","uploads",{uploadId}));
      await done.body?.cancel();
    } catch(error) {
      await this.request("DELETE","uploads",{uploadId}).then(r=>r.body?.cancel()).catch(()=>{});
      throw error;
    }
  }

  async get(key: string) {
    const response=await this.request("GET","objects",{key});
    if (response.status===404) {
      await response.body?.cancel();
      return this.legacy.get(key);
    }
    return Buffer.from(await (await this.checked(response)).arrayBuffer());
  }

  async delete(key: string) {
    const response=await this.request("DELETE","objects",{key});
    if (response.status!==404) await this.checked(response);
    await response.body?.cancel();
    await this.legacy.delete(key);
  }
}
