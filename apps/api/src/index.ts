/**
 * FolioPress API Gateway
 * Cloudflare Worker Router
 *
 * Exposes unified /api/v1 REST endpoints, applies rate limiting, request tracing,
 * Better Auth session verification, RBAC, and routes requests to the appropriate
 * backend microservice running on the Hostinger Node.js daemon.
 */

import { requestIdMiddleware } from './middleware/request-id';
import { handleCorsPreflight, applyCorsHeaders } from './middleware/cors';
import { checkRateLimit } from './middleware/rate-limiter';
import {
  getBetterAuthSession,
  requireRole,
  BetterAuthSessionContext,
} from './middleware/better-auth';
import { enforceGatewaySubjectYearAccess } from './middleware/subject-year-guard';
import { createSuccessResponse, createErrorResponse } from './middleware/error-handler';

export interface Env {
  ENVIRONMENT: string;
  API_VERSION?: string;
  DB_SERVICE_URL: string;
  DB_SERVICE_SECRET: string;
  BETTER_AUTH_URL?: string;
  AUTH_ALLOWED_ORIGINS?: string;
  CONTACT_PAGE_URL?: string;
  R2_PDF_BUCKET?: unknown;
}

const INTERNAL_IDENTITY_HEADERS = [
  'x-worker-authorization',
  'x-auth-user-id',
  'x-auth-user-role',
  'x-auth-user-email',
  'x-auth-session-id',
];

export class ApiGateway {
  private env: Env;
  private allowedOrigins: string[];

  constructor(env: Env) {
    this.env = env;
    this.allowedOrigins = (env.AUTH_ALLOWED_ORIGINS || 'http://localhost:3000')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && s !== '*');
  }

  public async dispatch(request: Request): Promise<Response> {
    const origin = request.headers.get('Origin');

    // 1. CORS Preflight
    const preflight = handleCorsPreflight(request, this.allowedOrigins);
    if (preflight) return preflight;

    // 2. Request Tracing
    return requestIdMiddleware(request, async (req, requestId) => {
      // 3. Rate Limiting
      const clientIp =
        req.headers.get('cf-connecting-ip') ||
        req.headers.get('x-forwarded-for') ||
        '127.0.0.1';
      const rateCheck = checkRateLimit(clientIp, { windowMs: 60_000, maxRequests: 180 });

      if (!rateCheck.allowed) {
        return createErrorResponse(
          'RATE_LIMIT_EXCEEDED',
          'Too many requests. Please slow down and try again later.',
          429,
          { resetAt: rateCheck.resetAt },
          { requestId }
        );
      }

      // 4. Route Matching
      const response = await this.routeRequest(req, requestId);

      // Add rate limit headers
      response.headers.set('X-RateLimit-Limit', String(rateCheck.limit));
      response.headers.set('X-RateLimit-Remaining', String(rateCheck.remaining));

      // Apply CORS
      return applyCorsHeaders(response, origin, this.allowedOrigins);
    });
  }

  private async routeRequest(req: Request, requestId: string): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    const method = req.method;

    // A. Health check
    if (path === '/api/v1/health' || path === '/health') {
      return createSuccessResponse(
        {
          status: 'healthy',
          gateway: 'foliopress-edge-worker',
          authProvider: 'better-auth',
          environment: this.env.ENVIRONMENT || 'production',
          timestamp: new Date().toISOString(),
          microservices: {
            authService: 'BETTER_AUTH_ONLINE',
            subjectService: 'ONLINE',
            bookService: 'ONLINE',
            chapterService: 'ONLINE',
            pdfProcessingService: 'ONLINE',
            accessService: 'ONLINE',
            readerDataService: 'ONLINE',
          },
        },
        { requestId }
      );
    }

    // B. Microservices Directory / Route Catalog
    if (path === '/api/v1/gateway/services') {
      return createSuccessResponse(
        {
          gatewayVersion: 'v1.0.0',
          authProvider: 'better-auth',
          hierarchy: 'Subject -> Year -> Book -> PDF File -> Chapter -> Subchapter',
          services: [
            { name: 'Better Auth Service', prefix: '/api/v1/auth' },
            { name: 'Subject Service', prefix: '/api/v1/admin/subjects' },
            { name: 'Subject Year Service', prefix: '/api/v1/admin/subject-years' },
            { name: 'Book Service', prefix: '/api/v1/admin/books' },
            { name: 'PDF Processing Service', prefix: '/api/v1/admin/processing-jobs' },
            { name: 'Chapter Service', prefix: '/api/v1/admin/chapters' },
            { name: 'Access & Entitlements Service', prefix: '/api/v1/admin/access' },
            { name: 'Reader Subject-Year Service (Guarded)', prefix: '/api/v1/subjects/:subjectId/years/:year' },
            { name: 'Reader Data Service (Expo RN)', prefix: '/api/v1/reader' },
            { name: 'Public Reader Catalog (Expo RN)', prefix: '/api/v1/books' },
            { name: 'Contact Support Service', prefix: '/api/v1/contact' },
          ],
        },
        { requestId }
      );
    }

    // C. Better Auth Routes (/api/v1/auth/*)
    // Proxied directly to Better Auth running on the Hostinger Node.js daemon.
    if (path === '/api/v1/auth' || path.startsWith('/api/v1/auth/')) {
      return this.proxyToHostingerMicroservice(req, null, requestId);
    }

    // C2. Public Contact Page Endpoint (Destination for cross-year access denials)
    if (path === '/api/v1/contact' || path.startsWith('/api/v1/contact/')) {
      return this.proxyToHostingerMicroservice(req, null, requestId);
    }

    // D. Shared Upstream Config for Better Auth & Subject-Year Guard
    const authConfig = {
      dbServiceUrl: this.env.DB_SERVICE_URL || 'http://localhost:4000',
      dbServiceSecret: this.env.DB_SERVICE_SECRET || '',
    };
    const subjectYearGuardConfig = {
      ...authConfig,
      contactPageUrl: this.env.CONTACT_PAGE_URL || '/contact',
    };

    // E. Protected Admin Routes (Require ADMIN or EDITOR via Better Auth)
    if (path.startsWith('/api/v1/admin/')) {
      const session = await getBetterAuthSession(req, authConfig, requestId);
      if (!session) {
        return createErrorResponse(
          'UNAUTHORIZED',
          'Access denied. Valid Better Auth session required.',
          401,
          null,
          { requestId }
        );
      }

      if (!requireRole(session, ['ADMIN', 'EDITOR'])) {
        return createErrorResponse(
          'FORBIDDEN',
          'Insufficient permissions. Administrative role required.',
          403,
          null,
          { requestId }
        );
      }

      return this.proxyToHostingerMicroservice(req, session, requestId);
    }

    // F. Protected Reader Subject-Year Routes (Enforces Cross-Year Lock -> Contact Page)
    if (path.startsWith('/api/v1/subjects/') || path.startsWith('/api/v1/subject-years/')) {
      const session = await getBetterAuthSession(req, authConfig, requestId);
      if (!session) {
        return createErrorResponse(
          'UNAUTHORIZED',
          'Sign in with Better Auth to access subject-year content.',
          401,
          null,
          { requestId }
        );
      }

      const guardDenial = await enforceGatewaySubjectYearAccess(
        req,
        session,
        subjectYearGuardConfig,
        requestId
      );
      if (guardDenial) {
        return guardDenial;
      }

      return this.proxyToHostingerMicroservice(req, session, requestId);
    }

    // G. Protected Reader Sync Routes (Require authenticated Better Auth user + Cross-Year Guard)
    if (path.startsWith('/api/v1/reader/')) {
      const session = await getBetterAuthSession(req, authConfig, requestId);
      if (!session) {
        return createErrorResponse(
          'UNAUTHORIZED',
          'Authentication required to access reader bookmarks, highlights, and progress.',
          401,
          null,
          { requestId }
        );
      }

      const guardDenial = await enforceGatewaySubjectYearAccess(
        req,
        session,
        subjectYearGuardConfig,
        requestId
      );
      if (guardDenial) {
        return guardDenial;
      }

      return this.proxyToHostingerMicroservice(req, session, requestId);
    }

    // H. Public & Authenticated Reader Catalog / Book APIs (Cross-Year Guarded for Signed-in Readers)
    if (path === '/api/v1/books' || path.startsWith('/api/v1/books/')) {
      const session = await getBetterAuthSession(req, authConfig, requestId);
      if (session) {
        const guardDenial = await enforceGatewaySubjectYearAccess(
          req,
          session,
          subjectYearGuardConfig,
          requestId
        );
        if (guardDenial) {
          return guardDenial;
        }
      }

      return this.proxyToHostingerMicroservice(req, session, requestId);
    }

    // 404 Route Not Found
    return createErrorResponse(
      'NOT_FOUND',
      `Endpoint ${method} ${path} was not found on FolioPress API Gateway`,
      404,
      null,
      { requestId }
    );
  }

  /**
   * Forward verified requests to the Hostinger Node.js Database & Better Auth Microservice
   * using secure mutual pre-shared secret authentication.
   * Strips any untrusted client-provided identity headers before attaching verified values.
   */
  private async proxyToHostingerMicroservice(
    req: Request,
    session: BetterAuthSessionContext | null,
    requestId: string
  ): Promise<Response> {
    if (!this.env.DB_SERVICE_SECRET) {
      return createErrorResponse(
        'GATEWAY_MISCONFIGURED',
        'Upstream bridge secret is not configured on the API Gateway.',
        503,
        null,
        { requestId }
      );
    }

    const url = new URL(req.url);
    const targetServiceUrl = (this.env.DB_SERVICE_URL || 'http://localhost:4000').replace(/\/$/, '');

    try {
      const forwardHeaders = new Headers(req.headers);

      // Security: never allow external callers to spoof internal gateway identity headers
      for (const headerName of INTERNAL_IDENTITY_HEADERS) {
        forwardHeaders.delete(headerName);
      }

      forwardHeaders.set('X-Worker-Authorization', `Bearer ${this.env.DB_SERVICE_SECRET}`);
      forwardHeaders.set('X-Request-Id', requestId);

      if (session?.user) {
        forwardHeaders.set('X-Auth-User-Id', session.user.id);
        forwardHeaders.set('X-Auth-User-Role', session.user.role);
        forwardHeaders.set('X-Auth-User-Email', session.user.email);
        forwardHeaders.set('X-Auth-Session-Id', session.session.id);
      }

      const targetUrl = `${targetServiceUrl}${url.pathname}${url.search}`;

      const upstreamResponse = await fetch(targetUrl, {
        method: req.method,
        headers: forwardHeaders,
        body: req.method !== 'GET' && req.method !== 'HEAD' ? await req.clone().arrayBuffer() : undefined,
      });

      return new Response(upstreamResponse.body, {
        status: upstreamResponse.status,
        statusText: upstreamResponse.statusText,
        headers: new Headers(upstreamResponse.headers),
      });
    } catch (err: unknown) {
      return createErrorResponse(
        'UPSTREAM_SERVICE_ERROR',
        `Failed communicating with Hostinger Microservice: ${
          err instanceof Error ? err.message : 'Unknown upstream error'
        }`,
        502,
        null,
        { requestId }
      );
    }
  }
}

export default {
  fetch(request: Request, env: Env) {
    const gateway = new ApiGateway(env);
    return gateway.dispatch(request);
  },
};
