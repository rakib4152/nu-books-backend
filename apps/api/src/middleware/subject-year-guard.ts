/**
 * Subject-Year Cross-Year Access Guard Middleware (Cloudflare Worker API Gateway)
 *
 * Enforces that a user enrolled in one Subject + Year (e.g., English 2025) cannot
 * enter another Year (e.g., English 2026) through any API route.
 *
 * When a cross-year or unauthorized year attempt is detected:
 * - Browser / HTML requests (or `?redirect=true`): HTTP 302 redirect to the Contact Page
 * - API / Next.js / Expo React Native clients: HTTP 403 Forbidden with `X-Redirect-To`
 *   header and `{ action: "REDIRECT_CONTACT", redirectTo, contactUrl }` payload
 */

import { BetterAuthSessionContext } from './better-auth';

export interface SubjectYearGatewayConfig {
  dbServiceUrl: string;
  dbServiceSecret: string;
  contactPageUrl?: string;
}

export interface SubjectYearTarget {
  subjectYearId?: string;
  subjectId?: string;
  year?: number;
  bookId?: string;
  chapterId?: string;
}

interface VerifyResponsePayload {
  success: boolean;
  data?: {
    allowed: boolean;
    code: 'ALLOWED' | 'CROSS_YEAR_ACCESS_DENIED' | 'SUBJECT_YEAR_ACCESS_DENIED' | 'TARGET_NOT_FOUND';
    reason: string;
    subjectId?: string;
    subjectName?: string;
    subjectYearId?: string;
    requestedYear?: number;
    allowedYears?: number[];
    redirectTo?: string | null;
    contactUrl?: string | null;
  };
}

function resolveSafeContactBaseUrl(configuredUrl?: string): string {
  const candidate = (configuredUrl || '/contact').trim();
  if (candidate.startsWith('/') && !candidate.startsWith('//')) {
    return candidate;
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString().replace(/\/$/, '');
    }
  } catch {
    // Fallback to safe relative path
  }
  return '/contact';
}

function buildContactUrls(
  decision: NonNullable<VerifyResponsePayload['data']>,
  configuredBaseUrl?: string
): { redirectTo: string; contactUrl: string } {
  const params = new URLSearchParams();
  params.set(
    'reason',
    decision.code === 'CROSS_YEAR_ACCESS_DENIED'
      ? 'cross_year_restricted'
      : 'subject_year_restricted'
  );
  if (decision.subjectId) params.set('subjectId', decision.subjectId);
  if (decision.subjectName) params.set('subject', decision.subjectName);
  if (decision.subjectYearId) params.set('subjectYearId', decision.subjectYearId);
  if (decision.requestedYear !== undefined) {
    params.set('requestedYear', String(decision.requestedYear));
  }
  if (decision.allowedYears && decision.allowedYears.length > 0) {
    params.set('allowedYears', decision.allowedYears.join(','));
  }

  const query = params.toString();
  const safeBase = resolveSafeContactBaseUrl(configuredBaseUrl);
  const separator = safeBase.includes('?') ? '&' : '?';
  const contactUrl = query ? `${safeBase}${separator}${query}` : safeBase;
  const redirectTo = query ? `/contact?${query}` : '/contact';

  return { redirectTo, contactUrl };
}

function shouldRespondWithHttpRedirect(req: Request, url: URL): boolean {
  const redirectParam = url.searchParams.get('redirect');
  if (redirectParam === 'true' || redirectParam === '1') {
    return true;
  }
  const accept = (req.headers.get('Accept') || '').toLowerCase();
  const wantsHtml = accept.includes('text/html');
  const prefersJson = accept.includes('application/json');
  return wantsHtml && !prefersJson && req.method === 'GET';
}

function readOptionalInt(value: string | null | undefined): number | undefined {
  if (!value) return undefined;
  const n = Number(value);
  return Number.isInteger(n) ? n : undefined;
}

/**
 * Extracts Subject/Year/Book/Chapter scope from URL path, query string, or JSON body.
 */
export async function extractSubjectYearTarget(req: Request): Promise<SubjectYearTarget> {
  const url = new URL(req.url);
  const path = url.pathname;
  const target: SubjectYearTarget = {};

  // Path pattern 1: /api/v1/subjects/:subjectId/years/:year(/...)
  const subjectYearPathMatch = path.match(/^\/api\/v1\/subjects\/([^/]+)\/years\/(\d{4})(?:\/.*)?$/);
  if (subjectYearPathMatch) {
    target.subjectId = decodeURIComponent(subjectYearPathMatch[1]);
    target.year = Number(subjectYearPathMatch[2]);
  }

  // Path pattern 2: /api/v1/subject-years/:subjectYearId(/...)
  const directSubjectYearMatch = path.match(/^\/api\/v1\/subject-years\/([^/]+)(?:\/.*)?$/);
  if (directSubjectYearMatch) {
    target.subjectYearId = decodeURIComponent(directSubjectYearMatch[1]);
  }

  // Path pattern 3: /api/v1/books/:bookId(/chapters)?
  const bookPathMatch = path.match(/^\/api\/v1\/books\/([^/]+)(?:\/.*)?$/);
  if (bookPathMatch) {
    target.bookId = decodeURIComponent(bookPathMatch[1]);
  }

  // Query parameters
  const qSubjectYearId = url.searchParams.get('subjectYearId')?.trim();
  const qSubjectId = url.searchParams.get('subjectId')?.trim();
  const qYear = readOptionalInt(url.searchParams.get('year'));
  const qBookId = url.searchParams.get('bookId')?.trim();
  const qChapterId = url.searchParams.get('chapterId')?.trim();

  if (!target.subjectYearId && qSubjectYearId) target.subjectYearId = qSubjectYearId;
  if (!target.subjectId && qSubjectId) target.subjectId = qSubjectId;
  if (target.year === undefined && qYear !== undefined) target.year = qYear;
  if (!target.bookId && qBookId) target.bookId = qBookId;
  if (!target.chapterId && qChapterId) target.chapterId = qChapterId;

  // Optional JSON body fields on mutating reader routes
  if (
    (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') &&
    (req.headers.get('Content-Type') || '').includes('application/json')
  ) {
    try {
      const body = (await req.clone().json()) as Record<string, unknown>;
      if (!target.subjectYearId && typeof body.subjectYearId === 'string') {
        target.subjectYearId = body.subjectYearId.trim();
      }
      if (!target.subjectId && typeof body.subjectId === 'string') {
        target.subjectId = body.subjectId.trim();
      }
      if (target.year === undefined && body.year !== undefined) {
        const parsed = readOptionalInt(String(body.year));
        if (parsed !== undefined) target.year = parsed;
      }
      if (!target.bookId && typeof body.bookId === 'string') {
        target.bookId = body.bookId.trim();
      }
      if (!target.chapterId && typeof body.chapterId === 'string') {
        target.chapterId = body.chapterId.trim();
      }
    } catch {
      // Malformed JSON will be handled by the downstream route validator
    }
  }

  return target;
}

/**
 * Gateway Middleware: Verifies whether the authenticated user may enter the requested
 * Subject + Year. Returns a Contact Page redirect Response (302 or 403 JSON) on violation,
 * or `null` when access is permitted.
 */
export async function enforceGatewaySubjectYearAccess(
  req: Request,
  session: BetterAuthSessionContext | null,
  config: SubjectYearGatewayConfig,
  requestId: string
): Promise<Response | null> {
  // Admins and Editors have full cross-year access
  if (session?.user?.role === 'ADMIN' || session?.user?.role === 'EDITOR') {
    return null;
  }

  // Only enforce user-scoped cross-year access when a reader session is present
  if (!session?.user) {
    return null;
  }

  const target = await extractSubjectYearTarget(req);
  const hasTarget = Boolean(
    target.subjectYearId ||
      target.bookId ||
      target.chapterId ||
      (target.subjectId && target.year !== undefined)
  );

  if (!hasTarget) {
    return null;
  }

  if (!config.dbServiceSecret) {
    return new Response(
      JSON.stringify({
        success: false,
        error: {
          code: 'GATEWAY_MISCONFIGURED',
          message: 'Upstream bridge secret is not configured on the API Gateway.',
        },
        meta: { requestId },
      }),
      {
        status: 503,
        headers: { 'Content-Type': 'application/json', 'X-Request-Id': requestId },
      }
    );
  }

  const verifyParams = new URLSearchParams();
  verifyParams.set('userId', session.user.id);
  verifyParams.set('userRole', session.user.role);
  if (target.subjectYearId) verifyParams.set('subjectYearId', target.subjectYearId);
  if (target.subjectId) verifyParams.set('subjectId', target.subjectId);
  if (target.year !== undefined) verifyParams.set('year', String(target.year));
  if (target.bookId) verifyParams.set('bookId', target.bookId);
  if (target.chapterId) verifyParams.set('chapterId', target.chapterId);

  const verifyUrl = `${config.dbServiceUrl.replace(/\/$/, '')}/api/v1/internal/access/verify-subject-year?${verifyParams.toString()}`;

  try {
    const res = await fetch(verifyUrl, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'X-Worker-Authorization': `Bearer ${config.dbServiceSecret}`,
        'X-Request-Id': requestId,
      },
    });

    if (!res.ok) {
      // Fail closed if upstream verification service returns an error
      return new Response(
        JSON.stringify({
          success: false,
          error: {
            code: 'ACCESS_VERIFICATION_UNAVAILABLE',
            message: 'Unable to verify subject-year access right now. Please try again.',
          },
          meta: { requestId },
        }),
        {
          status: 503,
          headers: { 'Content-Type': 'application/json', 'X-Request-Id': requestId },
        }
      );
    }

    const payload = (await res.json()) as VerifyResponsePayload;
    const decision = payload.data;

    if (!decision || decision.allowed || decision.code === 'TARGET_NOT_FOUND') {
      return null;
    }

    const { redirectTo, contactUrl } = buildContactUrls(decision, config.contactPageUrl);
    const url = new URL(req.url);

    if (shouldRespondWithHttpRedirect(req, url)) {
      return new Response(null, {
        status: 302,
        headers: {
          Location: contactUrl,
          'X-Redirect-To': contactUrl,
          'X-Request-Id': requestId,
        },
      });
    }

    return new Response(
      JSON.stringify({
        success: false,
        error: {
          code: decision.code,
          message: decision.reason,
          action: 'REDIRECT_CONTACT',
          redirectTo,
          contactUrl,
          details: {
            subjectId: decision.subjectId ?? null,
            subjectName: decision.subjectName ?? null,
            subjectYearId: decision.subjectYearId ?? null,
            requestedYear: decision.requestedYear ?? null,
            allowedYears: decision.allowedYears ?? [],
          },
        },
        meta: {
          requestId,
          timestamp: new Date().toISOString(),
        },
      }),
      {
        status: 403,
        headers: {
          'Content-Type': 'application/json',
          'X-Redirect-To': contactUrl,
          'X-Request-Id': requestId,
        },
      }
    );
  } catch {
    return new Response(
      JSON.stringify({
        success: false,
        error: {
          code: 'ACCESS_VERIFICATION_UNAVAILABLE',
          message: 'Unable to verify subject-year access right now. Please try again.',
        },
        meta: { requestId },
      }),
      {
        status: 503,
        headers: { 'Content-Type': 'application/json', 'X-Request-Id': requestId },
      }
    );
  }
}
