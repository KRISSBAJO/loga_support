import { request } from "../lib/api.ts";

export const COMPANY_SIZES = ["1-9", "10-49", "50-99", "100-249", "250-499", "500-999", "1000-4999", "5000+"] as const;

export interface SignupDetails {
  email: string;
  first_name: string;
  last_name: string;
  phone?: string;
  company_name: string;
  company_size: string;
  use_case: "customers" | "employees" | "both";
  accept_terms: boolean;
  /** Handed out with the form, sent back with it. */
  form_token?: string;
  /** Left empty by people. See the hidden field in Signup.tsx. */
  website?: string;
}

export interface SignupOptions {
  terms_url: string | null;
  privacy_url: string | null;
  help_center_domain: string;
  form_token: string;
}

export interface VerifiedSignup {
  email: string;
  first_name: string;
  company_name: string;
  suggested_slug: string;
  needs_password: boolean;
}

export const signupApi = {
  options: () => request<SignupOptions>("/v1/signup/options"),
  start: (details: SignupDetails) => request<void>("/v1/signup", { method: "POST", body: details }),
  resend: (email: string) => request<void>("/v1/signup/resend", { method: "POST", body: { email } }),
  verify: (token: string) => request<VerifiedSignup>("/v1/signup/verify", { method: "POST", body: { token } }),
  address: (slug: string) =>
    request<{ slug: string; available: boolean; problem: string | null }>(`/v1/signup/address?slug=${encodeURIComponent(slug)}`),
  complete: (token: string, slug: string, password: string | undefined) =>
    request<{ workspace: { slug: string; name: string } }>("/v1/signup/complete", {
      method: "POST",
      body: { token, slug, password },
    }),
};
