export type Workspace = { slug: string; name: string };
export type Profile = { employee_portal_url?:string; desks?:string[]; ai?:{enabled:boolean;available:boolean}; role?:string; membership_id: string; display_name: string; role_name: string; permissions: string[]; billing: { paused: boolean }; support?:boolean; demo: boolean; desk: string; workspace: Workspace };
export type Directory = {
  people: { id: string; display_name: string; responsibilities: string | null }[];
  teams: { id: string; name: string; lead_name: string | null }[];
};

export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) { super(message); }
}

export async function request<T>(origin: string, path: string, signal: AbortSignal, init: RequestInit = {}): Promise<T | undefined> {
  const response = await fetch(origin + "/v1/" + path, {
    ...init, credentials: "include", signal,
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new ApiError(response.status, payload?.error?.message ?? "The workspace could not complete this request.",payload?.error?.code);
  }
  return response.status === 204 ? undefined : await response.json();
}

