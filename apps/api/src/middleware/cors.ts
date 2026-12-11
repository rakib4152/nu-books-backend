/**
 * CORS Middleware for API Gateway
 * Enforces explicit origin allowlist (never wildcard '*' with credentials)
 * so Better Auth cookies and Bearer tokens work safely across Admin and Reader origins.
 */

function resolveAllowedOrigin(origin: string | null, allowedOrigins: string[]): string | null {
  if (!origin) return null;
  const explicitOrigins = allowedOrigins.filter((item) => item && item !== '*');
  if (explicitOrigins.includes(origin)) {
    return origin;
  }
  return null;
}

export function handleCorsPreflight(req: Request, allowedOrigins: string[]): Response | null {
  if (req.method === 'OPTIONS') {
    const origin = req.headers.get('Origin');
    const matchedOrigin = resolveAllowedOrigin(origin, allowedOrigins);

    const headers = new Headers({
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers':
        'Content-Type, Authorization, X-Requested-With, X-Request-Id',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    });

    if (matchedOrigin) {
      headers.set('Access-Control-Allow-Origin', matchedOrigin);
      headers.set('Access-Control-Allow-Credentials', 'true');
    }

    return new Response(null, {
      status: 204,
      headers,
    });
  }
  return null;
}

export function applyCorsHeaders(
  response: Response,
  origin: string | null,
  allowedOrigins: string[]
): Response {
  const matchedOrigin = resolveAllowedOrigin(origin, allowedOrigins);
  const newHeaders = new Headers(response.headers);
  newHeaders.set('Vary', 'Origin');
  newHeaders.set(
    'Access-Control-Expose-Headers',
    'X-Request-Id, X-RateLimit-Limit, X-RateLimit-Remaining, X-Redirect-To, set-auth-token'
  );

  if (matchedOrigin) {
    newHeaders.set('Access-Control-Allow-Origin', matchedOrigin);
    newHeaders.set('Access-Control-Allow-Credentials', 'true');
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: newHeaders,
  });
}
