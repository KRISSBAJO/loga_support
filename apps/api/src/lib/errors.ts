/** An error the caller can act on. Anything else is reported as a 500 without detail. */
export class DomainError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "DomainError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const notFound = (what: string) => new DomainError(404, "not_found", `${what} not found`);
export const unauthorized = (message = "Authentication required") => new DomainError(401, "unauthorized", message);
