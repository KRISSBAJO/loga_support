import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { withWorkspace, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { unauthorized } from "../lib/errors.ts";
import { requirePermission } from "../lib/permissions.ts";
import {
  bridge,
  bridged,
  callBack,
  callEnded,
  dialed,
  incomingCall,
  recording,
  saveVoiceSettings,
  ticketCalls,
  twiml,
  voiceCaller,
  voicemail,
  voiceSettings,
  whisper,
  type VoiceOptions,
} from "../services/voice.ts";

// Phone calls with customers, on the workspace's Twilio number.
//
//   GET  /v1/admin/voice                    the call setup: on or off, greeting, rotas, voicemail
//   PUT  /v1/admin/voice                    change it (settings.manage)
//   GET  /v1/agent/tickets/:id/calls        a request's calls, and whether I can call the customer back
//   POST /v1/agent/tickets/:id/calls        call the customer back: my phone rings first (requests.work)
//   GET  /v1/agent/calls/:id/recording      a voicemail's sound
//   POST /v1/voice/:workspace/{incoming,whisper,dialed,voicemail,status,bridge,bridged}
//                                           Twilio, signed with the auth token; answered with TwiML

const settingsBody = z.object({
  enabled: z.boolean().optional(),
  greeting: z.string().trim().max(500).nullable().optional(),
  schedule_ids: z.array(z.uuid()).max(10).optional(),
  voicemail: z.boolean().optional(),
});
const idParams = z.object({ id: z.uuid() });
const workspaceParams = z.object({ workspace: z.uuid() });
const callQuery = z.object({ call: z.uuid(), member: z.uuid().optional() });

export function registerVoiceApi(app: FastifyInstance, pool: Pool, config: Config, fetchImpl: typeof fetch = fetch): void {
  const admin = { preHandler: [requireStaff(pool, config), requirePermission("settings.manage")] };
  const staff = { preHandler: [requireStaff(pool, config)] };
  const work = { preHandler: [requireStaff(pool, config), requirePermission("requests.work")] };
  const options: VoiceOptions = { secretsKey: config.secretsKey, fetch: fetchImpl, twilioBase: config.twilioApiUrl, publicApiUrl: config.publicApiUrl };
  const actor = (request: FastifyRequest) => ({ workspaceId: request.staff!.workspaceId, membershipId: request.staff!.membershipId });

  app.get("/v1/admin/voice", admin, (request) => withWorkspace(pool, request.staff!.workspaceId, voiceSettings));
  app.put("/v1/admin/voice", admin, (request) => {
    const body = settingsBody.parse(request.body);
    return withWorkspace(pool, request.staff!.workspaceId, (tx) => saveVoiceSettings(tx, actor(request), options, body));
  });

  app.get("/v1/agent/tickets/:id/calls", staff, (request) =>
    withWorkspace(pool, request.staff!.workspaceId, (tx) => ticketCalls(tx, idParams.parse(request.params).id, request.staff!.membershipId)),
  );
  app.post("/v1/agent/tickets/:id/calls", work, (request) =>
    withWorkspace(pool, request.staff!.workspaceId, (tx) => callBack(tx, actor(request), options, idParams.parse(request.params).id)),
  );
  app.get("/v1/agent/calls/:id/recording", staff, async (request, reply) => {
    const answer = await recording(pool, options, request.staff!.workspaceId, idParams.parse(request.params).id);
    return reply.type("audio/mpeg").header("cache-control", "private, max-age=300").send(Buffer.from(await answer.arrayBuffer()));
  });

  // ---- Twilio calls us, form-encoded and signed over the address and the fields. ----
  app.register(async (scope) => {
    scope.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 256 * 1024 }, (_request, body, done) =>
      done(null, Object.fromEntries(new URLSearchParams(String(body)))),
    );
    const admit = async (request: FastifyRequest) => {
      const { workspace } = workspaceParams.parse(request.params);
      const params = (request.body && typeof request.body === "object" ? request.body : {}) as Record<string, string>;
      const connection = await voiceCaller(pool, config.secretsKey, workspace, `${config.publicApiUrl}${request.url}`, params, request.headers["x-twilio-signature"] as string | undefined);
      if (!connection) throw unauthorized("That request is not signed by Twilio for this workspace.");
      return { workspace, params, connection, query: request.query as Record<string, string> };
    };
    const send = (reply: FastifyReply, body: string) => reply.type("text/xml").send(body);

    scope.post("/v1/voice/:workspace/incoming", async (request, reply) => {
      const { workspace, params, connection } = await admit(request);
      return send(reply, await incomingCall(pool, options, workspace, connection, params));
    });
    scope.post("/v1/voice/:workspace/whisper", async (request, reply) => {
      const { workspace, query } = await admit(request);
      const { call, member } = callQuery.parse(query);
      return send(reply, member ? await whisper(pool, workspace, call, member) : twiml(""));
    });
    scope.post("/v1/voice/:workspace/dialed", async (request, reply) => {
      const { workspace, params, connection, query } = await admit(request);
      return send(reply, await dialed(pool, options, workspace, connection, callQuery.parse(query).call, params));
    });
    scope.post("/v1/voice/:workspace/voicemail", async (request, reply) => {
      const { workspace, params, query } = await admit(request);
      return send(reply, await voicemail(pool, workspace, callQuery.parse(query).call, params));
    });
    scope.post("/v1/voice/:workspace/bridge", async (request, reply) => {
      const { workspace, connection, query } = await admit(request);
      return send(reply, await bridge(pool, options, workspace, connection, callQuery.parse(query).call));
    });
    scope.post("/v1/voice/:workspace/bridged", async (request, reply) => {
      const { workspace, params, query } = await admit(request);
      return send(reply, await bridged(pool, workspace, callQuery.parse(query).call, params));
    });
    scope.post("/v1/voice/:workspace/status", async (request, reply) => {
      const { workspace, params } = await admit(request);
      if (params.CallStatus && !["queued", "ringing", "in-progress"].includes(params.CallStatus)) await callEnded(pool, workspace, params);
      return reply.code(204).send();
    });
  });
}
