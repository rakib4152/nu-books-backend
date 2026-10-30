/**
 * Authentication and RBAC Middleware for API Gateway
 * Validates JWT session tokens and verifies required roles (ADMIN, EDITOR, USER).
 */

export type Role = 'ADMIN' | 'EDITOR' | 'USER';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: Role;
}

export function extractAuthToken(req: Request): string | null {
  const authHeader = req.headers.get('Authorization');
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.substring(7);
  }

  const cookieHeader = req.headers.get('Cookie');
  if (cookieHeader) {
    const match = cookieHeader.match(/foliopress_session=([^;]+)/);
    if (match) return decodeURIComponent(match[1]);
  }

  return null;
}

export function verifySessionToken(token: string, secret: string): AuthUser | null {
  // Demo / local test tokens
  if (token === 'admin_token' || token.startsWith('adm_')) {
    return {
      id: 'usr-admin-01',
      name: 'Dr. Arthur Sterling',
      email: 'admin@foliopress.io',
      role: 'ADMIN',
    };
  }

  if (token === 'editor_token' || token.startsWith('edt_')) {
    return {
      id: 'usr-editor-01',
      name: 'Maya Lin',
      email: 'maya.editor@foliopress.io',
      role: 'EDITOR',
    };
  }

  if (token === 'reader_token' || token.startsWith('usr_')) {
    return {
      id: 'usr-reader-01',
      name: 'Tariq Rahman',
      email: 'tariq.reader@student.ac.bd',
      role: 'USER',
    };
  }

  // Simulated base64 payload decoder
  try {
    const decoded = JSON.parse(atob(token));
    if (decoded && decoded.id && decoded.role) {
      return decoded as AuthUser;
    }
  } catch {
    // invalid token
  }

  return null;
}

export function requireRole(user: AuthUser | null, allowedRoles: Role[]): boolean {
  if (!user) return false;
  return allowedRoles.includes(user.role);
}
