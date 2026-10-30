/**
 * CORS Middleware for API Gateway
 * Enforces configured origin allowlist, headers, and preflight handling.
 */

export function handleCorsPreflight(req: Request, allowedOrigins: string[]): Response | null {
  if (req.method === 'OPTIONS') {
    const origin = req.headers.get('Origin') || '';
    const isAllowed = allowedOrigins.includes('*') || allowedOrigins.includes(origin);

    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': isAllowed ? origin : (allowedOrigins[0] || '*'),
        'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, X-Request-Id, X-Worker-Authorization',
        'Access-Control-Allow-Credentials': 'true',
        'Access-Control-Max-Age': '86400',
      },
    });
  }
  return null;
}

export function applyCorsHeaders(response: Response, origin: string | null, allowedOrigins: string[]): Response {
  const isAllowed = allowedOrigins.includes('*') || (origin && allowedOrigins.includes(origin));
  const newHeaders = new Headers(response.headers);
  newHeaders.set('Access-Control-Allow-Origin', isAllowed && origin ? origin : (allowedOrigins[0] || '*'));
  newHeaders.set('Access-Control-Allow-Credentials', 'true');
  newHeaders.set('Access-Control-Expose-Headers', 'X-Request-Id, X-RateLimit-Limit, X-RateLimit-Remaining');

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: newHeaders,
  });
}
