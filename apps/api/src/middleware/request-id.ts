/**
 * Request ID Middleware for API Gateway
 * Injects a unique tracing X-Request-Id into request context and response headers.
 */

export function generateRequestId(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `req-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
}

export async function requestIdMiddleware(
  req: Request,
  next: (req: Request, requestId: string) => Promise<Response>
): Promise<Response> {
  const existingId = req.headers.get('x-request-id');
  const requestId = existingId || generateRequestId();

  const response = await next(req, requestId);
  response.headers.set('X-Request-Id', requestId);
  return response;
}
