/** OpenAI-shaped errors: `{ error: { message, type, code } }`. */
export type ErrorType = "invalid_request_error" | "authentication_error" | "permission_error" | "insufficient_balance" | "not_found_error" | "rate_limit_error" | "provider_error" | "server_error";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly type: ErrorType,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }

  body(): { error: { message: string; type: ErrorType; code: string } & Record<string, unknown> } {
    return { error: { message: this.message, type: this.type, code: this.code, ...this.extra } };
  }
}

export const badRequest = (code: string, message: string) => new ApiError(400, "invalid_request_error", code, message);
export const unauthorized = (message = "missing or invalid API key") => new ApiError(401, "authentication_error", "invalid_api_key", message);
export const paymentRequired = (message: string, extra: Record<string, unknown> = {}) => new ApiError(402, "insufficient_balance", "insufficient_balance", message, extra);
export const notFound = (code: string, message: string) => new ApiError(404, "not_found_error", code, message);
export const rateLimited = (message = "rate limit exceeded") => new ApiError(429, "rate_limit_error", "rate_limited", message);
export const noProvider = (message: string, extra: Record<string, unknown> = {}) => new ApiError(503, "provider_error", "no_provider_available", message, extra);

export function errorResponse(e: ApiError, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(e.body()), { status: e.status, headers: { "content-type": "application/json", ...headers } });
}
