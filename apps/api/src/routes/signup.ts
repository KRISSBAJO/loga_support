import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { STAFF_COOKIE } from "../lib/auth.ts";
import { DomainError } from "../lib/errors.ts";
import {
  COMPANY_SIZES,
  completeSignup,
  resendSignupEmail,
  slugAvailable,
  slugProblem,
  startSignup,
  USE_CASES,
  verifySignup,
} from "../services/signup.ts";

// Public registration endpoints. Each is rate limited, and none reveals
// whether an email address already has an account.

const name = z.string().trim().min(1).max(80);
const startBody = z.object({
  email: z.email().max(320),
  first_name: name,
  last_name: name,
  // Optional. Digits with the usual separators; stored as typed.
  phone: z.string().trim().regex(/^\+?[0-9 ()./-]{5,32}$/, "Enter a phone number, or leave it empty.").optional(),
  company_name: z.string().trim().min(1).max(120),
  company_size: z.enum(COMPANY_SIZES),
  use_case: z.enum(USE_CASES),
  accept_terms: z.boolean().default(false),
});
const resendBody = z.object({ email: z.email().max(320) });
const token = z.string().min(20).max(200);
const verifyBody = z.object({ token });
const completeBody = z.object({
  token,
  slug: z.string().trim().toLowerCase().min(3).max(40),
  password: z.string().min(10, "Use at least 10 characters.").max(200).optional(),
});
const slugQuery = z.object({ slug: z.string().trim().toLowerCase().min(1).max(60) });

export function registerSignupApi(app: FastifyInstance, pool: Pool, config: Config): void {
  const limited = { config: { rateLimit: { max: config.rateLimits.signup, timeWindow: "1 minute" } } };
  const sameOrigin = (request: FastifyRequest) => {
    const origin = request.headers.origin;
    if (origin && origin !== config.webOrigin) {
      throw new DomainError(403, "forbidden_origin", "Requests from this origin are not allowed.");
    }
  };

  /** Tells the registration form whether to show the terms line. */
  app.get("/v1/signup/options", async () => ({
    terms_url: config.termsUrl,
    privacy_url: config.privacyUrl,
    company_sizes: COMPANY_SIZES,
    // The address step shows "<address>.<this>" as the future help center.
    help_center_domain: config.portalBaseDomain,
  }));

  app.post("/v1/signup", limited, async (request, reply) => {
    sameOrigin(request);
    const body = startBody.parse(request.body);
    await startSignup(pool, config, {
      email: body.email,
      firstName: body.first_name,
      lastName: body.last_name,
      phone: body.phone,
      companyName: body.company_name,
      companySize: body.company_size,
      useCase: body.use_case,
      acceptedTerms: body.accept_terms,
    });
    return reply.code(204).send();
  });

  app.post("/v1/signup/resend", limited, async (request, reply) => {
    sameOrigin(request);
    await resendSignupEmail(pool, resendBody.parse(request.body).email);
    return reply.code(204).send();
  });

  app.post("/v1/signup/verify", limited, async (request) => {
    sameOrigin(request);
    return verifySignup(pool, verifyBody.parse(request.body).token);
  });

  app.get("/v1/signup/address", limited, async (request) => {
    const { slug } = slugQuery.parse(request.query);
    const problem = slugProblem(slug);
    return { slug, available: problem === null && (await slugAvailable(pool, slug)), problem };
  });

  app.post("/v1/signup/complete", limited, async (request, reply) => {
    sameOrigin(request);
    const body = completeBody.parse(request.body);
    const created = await completeSignup(pool, config, body);
    reply.setCookie(STAFF_COOKIE, created.session.token, {
      httpOnly: true,
      sameSite: "lax",
      secure: config.production,
      path: "/",
      expires: created.session.expiresAt,
    });
    return reply.code(201).send({ workspace: created.workspace });
  });
}
