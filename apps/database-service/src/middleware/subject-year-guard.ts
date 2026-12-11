/**
 * Subject-Year Cross-Year Access Guard Middleware (Hostinger Node.js Daemon)
 *
 * Enforces the domain rule:
 * Users enrolled in a Subject for a specific Year (e.g., English 2025) cannot enter
 * another Year (e.g., English 2026). Any cross-year or unauthorized year access attempt
 * directs the user to the Contact Page:
 *   - Browser navigation (`Accept: text/html` or `?redirect=true`): HTTP 302 Found -> Contact Page
 *   - REST / SPA / Expo RN clients: HTTP 403 Forbidden + `X-Redirect-To` header + `redirectTo` / `contactUrl` payload
 */

import { Request, Response, NextFunction } from 'express';
import { db } from '../../../../src/lib/database';

export interface SubjectYearGuardOptions {
  /**
   * When true, requires an authenticated user header (`X-Auth-User-Id`) before checking subject-year scope.
   * When false (e.g. public catalog routes), enforces cross-year restriction whenever a user session is present.
   */
  requireAuth?: boolean;
  /**
   * Which route param represents the book ID (e.g. 'id' on /api/v1/books/:id, 'bookId' on /api/v1/reader/:bookId).
   */
  bookIdParam?: string;
}

export interface ContactRedirectInfo {
  redirectTo: string;
  contactUrl: string;
}

/**
 * Validates server-configured contact URL to prevent open redirects or unsafe schemes.
 */
export function resolveSafeContactBaseUrl(configuredUrl?: string): string {
  const candidate = (configuredUrl || process.env.CONTACT_PAGE_URL || '/contact').trim();
  if (candidate.startsWith('/') && !candidate.startsWith('//')) {
    return candidate;
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString().replace(/\/$/, '');
    }
  } catch {
    // Fall back to relative /contact path
  }
  return '/contact';
}

export function buildContactRedirectUrls(
  decision: {
    code: string;
    subjectId?: string;
    subjectName?: string;
    subjectYearId?: string;
    requestedYear?: number;
    allowedYears?: number[];
  },
  configuredBaseUrl?: string
): ContactRedirectInfo {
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
  if (decision.requestedYear !== undefined) params.set('requestedYear', String(decision.requestedYear));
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

function shouldRespondWithHttpRedirect(req: Request): boolean {
  if (req.query.redirect === 'true' || req.query.redirect === '1') {
    return true;
  }
  const accept = (req.headers.accept || '').toLowerCase();
  const wantsHtml = accept.includes('text/html');
  const prefersJson = accept.includes('application/json');
  return wantsHtml && !prefersJson && req.method === 'GET';
}

export function sendContactPageDenial(
  req: Request,
  res: Response,
  decision: {
    code: string;
    reason: string;
    subjectId?: string;
    subjectName?: string;
    subjectYearId?: string;
    requestedYear?: number;
    allowedYears?: number[];
  }
): void {
  const { redirectTo, contactUrl } = buildContactRedirectUrls(decision);

  if (shouldRespondWithHttpRedirect(req)) {
    res.redirect(302, contactUrl);
    return;
  }

  res.setHeader('X-Redirect-To', contactUrl);
  res.status(403).json({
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
  });
}

function readSingleString(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim();
  }
  return undefined;
}

export function enforceSubjectYearAccess(options: SubjectYearGuardOptions = {}) {
  const { requireAuth = false, bookIdParam } = options;

  return (req: Request, res: Response, next: NextFunction): void => {
    const userId = readSingleString(req.headers['x-auth-user-id']);
    const userRole = readSingleString(req.headers['x-auth-user-role']) || 'USER';

    // Admins & Editors bypass reader subject-year restrictions
    if (userRole === 'ADMIN' || userRole === 'EDITOR') {
      next();
      return;
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;

    const subjectYearId =
      readSingleString(req.params.subjectYearId) ||
      readSingleString(req.query.subjectYearId) ||
      readSingleString(body.subjectYearId);

    const subjectId =
      readSingleString(req.params.subjectId) ||
      readSingleString(req.query.subjectId) ||
      readSingleString(body.subjectId);

    const rawYear =
      readSingleString(req.params.year) ||
      readSingleString(req.query.year) ||
      (body.year !== undefined ? String(body.year) : undefined);
    const parsedYear = rawYear !== undefined ? Number(rawYear) : undefined;
    const year = parsedYear !== undefined && Number.isInteger(parsedYear) ? parsedYear : undefined;

    const bookId =
      (bookIdParam ? readSingleString(req.params[bookIdParam]) : undefined) ||
      readSingleString(req.params.bookId) ||
      readSingleString(req.query.bookId) ||
      readSingleString(body.bookId);

    const chapterId =
      readSingleString(req.params.chapterId) ||
      readSingleString(req.query.chapterId) ||
      readSingleString(body.chapterId);

    const hasTarget = Boolean(subjectYearId || bookId || chapterId || (subjectId && year !== undefined));

    // If caller is not targeting a specific subject-year (e.g., unfiltered catalog), continue
    if (!hasTarget) {
      if (requireAuth && !userId) {
        res.status(401).json({
          success: false,
          error: {
            code: 'UNAUTHORIZED',
            message: 'Authentication required via Better Auth.',
          },
        });
        return;
      }
      next();
      return;
    }

    if (!userId) {
      if (requireAuth) {
        res.status(401).json({
          success: false,
          error: {
            code: 'UNAUTHORIZED',
            message: 'Sign in with Better Auth to access this subject year.',
          },
        });
        return;
      }
      // Unauthenticated request to a subject-year resource: verify if it is a year-locked route
      next();
      return;
    }

    const decision = db.checkUserSubjectYearAccess({
      userId,
      userRole,
      subjectYearId,
      subjectId,
      year,
      bookId,
      chapterId,
    });

    // Let the route handler return 404 when the requested resource does not exist
    if (decision.code === 'TARGET_NOT_FOUND') {
      next();
      return;
    }

    if (!decision.allowed) {
      sendContactPageDenial(req, res, decision);
      return;
    }

    next();
  };
}
