/**
 * Better Auth Session & RBAC Middleware for Cloudflare Worker API Gateway
 *
 * Delegates all session verification exclusively to the Better Auth service
 * (`GET /api/v1/auth/get-session`) over the authenticated Hostinger daemon bridge.
 * Supports both HttpOnly session cookies (Web Admin Panel) and Bearer tokens
 * (Expo React Native Reader app via the Better Auth bearer plugin).
 */

export type Role = 'ADMIN' | 'EDITOR' | 'USER';

export interface BetterAuthUser {
  id: string;
  name: string;
  email: string;
  emailVerified?: boolean;
  image?: string | null;
  role: Role;
}

export interface BetterAuthSessionRecord {
  id: string;
  userId: string;
  expiresAt: string;
  token?: string;
}

export interface BetterAuthSessionContext {
  user: BetterAuthUser;
  session: BetterAuthSessionRecord;
}

export interface BetterAuthGatewayConfig {
  dbServiceUrl: string;
  dbServiceSecret: string;
}

export function hasBetterAuthCredentials(req: Request): boolean {
  const authHeader = req.headers.get('Authorization');
  if (authHeader && authHeader.startsWith('Bearer ') && authHeader.length > 7) {
    return true;
  }

  const cookieHeader = req.headers.get('Cookie');
  if (
    cookieHeader &&
    (cookieHeader.includes('better-auth.session_token=') ||
      cookieHeader.includes('__Secure-better-auth.session_token='))
  ) {
    return true;
  }

  return false;
}

function normalizeRole(rawRole: unknown): Role {
  if (rawRole === 'ADMIN' || rawRole === 'EDITOR' || rawRole === 'USER') {
    return rawRole;
  }
  return 'USER';
}

/**
 * Verifies the caller's session against the Better Auth service on the Hostinger daemon.
 * Returns null if unauthenticated, expired, or if Better Auth rejects the credentials.
 */
export async function getBetterAuthSession(
  req: Request,
  config: BetterAuthGatewayConfig,
  requestId: string
): Promise<BetterAuthSessionContext | null> {
  if (!hasBetterAuthCredentials(req) || !config.dbServiceSecret) {
    return null;
  }

  const headers = new Headers();
  headers.set('Accept', 'application/json');
  headers.set('X-Worker-Authorization', `Bearer ${config.dbServiceSecret}`);
  headers.set('X-Request-Id', requestId);

  const cookie = req.headers.get('Cookie');
  if (cookie) {
    headers.set('Cookie', cookie);
  }

  const authorization = req.headers.get('Authorization');
  if (authorization) {
    headers.set('Authorization', authorization);
  }

  const origin = req.headers.get('Origin');
  if (origin) {
    headers.set('Origin', origin);
  }

  const userAgent = req.headers.get('User-Agent');
  if (userAgent) {
    headers.set('User-Agent', userAgent);
  }

  const sessionUrl = `${config.dbServiceUrl.replace(/\/$/, '')}/api/v1/auth/get-session`;

  try {
    const res = await fetch(sessionUrl, {
      method: 'GET',
      headers,
    });

    if (!res.ok) {
      return null;
    }

    const payload = (await res.json()) as {
      user?: Partial<BetterAuthUser>;
      session?: Partial<BetterAuthSessionRecord>;
    } | null;

    if (!payload?.user?.id || !payload?.user?.email || !payload?.session?.id) {
      return null;
    }

    return {
      user: {
        id: payload.user.id,
        name: payload.user.name || payload.user.email,
        email: payload.user.email,
        emailVerified: Boolean(payload.user.emailVerified),
        image: payload.user.image ?? null,
        role: normalizeRole(payload.user.role),
      },
      session: {
        id: payload.session.id,
        userId: payload.session.userId || payload.user.id,
        expiresAt: payload.session.expiresAt || '',
      },
    };
  } catch {
    return null;
  }
}

export function requireRole(
  session: BetterAuthSessionContext | null,
  allowedRoles: Role[]
): boolean {
  if (!session?.user) return false;
  return allowedRoles.includes(session.user.role);
}
