/**
 * FolioPress Better Auth Service
 *
 * Sole authentication & session management service for FolioPress.
 * Runs inside the Hostinger Node.js daemon alongside MySQL via Prisma ORM,
 * and is exposed through the Cloudflare Worker API Gateway under `/api/v1/auth/*`.
 *
 * Supports:
 * - Cookie-based HttpOnly sessions for the Admin Dashboard (Next.js)
 * - Bearer token sessions (`better-auth/plugins` bearer) for the Expo React Native Reader app
 * - Role-based access control (`ADMIN`, `EDITOR`, `USER`) with `input: false` mass-assignment protection
 */

import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { betterAuth } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { bearer } from 'better-auth/plugins';

export type BetterAuthRole = 'ADMIN' | 'EDITOR' | 'USER';

const EPHEMERAL_DEV_SECRET = crypto.randomBytes(32).toString('hex');

function resolveAuthSecret(): string {
  const secret = process.env.BETTER_AUTH_SECRET?.trim();
  if (secret && secret.length >= 32) {
    return secret;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'BETTER_AUTH_SECRET must be configured with at least 32 characters in production.'
    );
  }
  return secret || EPHEMERAL_DEV_SECRET;
}

function resolveTrustedOrigins(): string[] {
  const raw =
    process.env.BETTER_AUTH_TRUSTED_ORIGINS ||
    process.env.AUTH_ALLOWED_ORIGINS ||
    'http://localhost:3000';

  return raw
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0 && origin !== '*');
}

function resolveDatabaseAdapter(providedPrismaClient?: Record<string, unknown>) {
  if (providedPrismaClient) {
    return prismaAdapter(providedPrismaClient, {
      provider: 'mysql',
    });
  }

  // On Hostinger Node.js runtime with DATABASE_URL configured, load generated PrismaClient
  if (process.env.DATABASE_URL) {
    try {
      const require = createRequire(import.meta.url);
      const prismaModule = require('@prisma/client') as {
        PrismaClient?: new () => Record<string, unknown>;
      };
      if (prismaModule?.PrismaClient) {
        const prisma = new prismaModule.PrismaClient();
        return prismaAdapter(prisma, {
          provider: 'mysql',
        });
      }
    } catch (err) {
      if (process.env.NODE_ENV === 'production') {
        throw new Error(
          `Failed to initialize @prisma/client for Better Auth MySQL adapter: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
      }
    }
  }

  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'DATABASE_URL and a generated @prisma/client are required for Better Auth in production.'
    );
  }

  // Local dev/test fallback when Hostinger MySQL is not attached
  const memoryDb = {
    user: [],
    session: [],
    account: [],
    verification: [],
  };

  return memoryAdapter(memoryDb);
}

export function createBetterAuth(prismaClient?: Record<string, unknown>) {
  const isProduction = process.env.NODE_ENV === 'production';

  return betterAuth({
    appName: 'FolioPress',
    basePath: '/api/v1/auth',
    baseURL: process.env.BETTER_AUTH_URL || 'http://localhost:4000',
    secret: resolveAuthSecret(),
    trustedOrigins: resolveTrustedOrigins(),
    database: resolveDatabaseAdapter(prismaClient),
    emailAndPassword: {
      enabled: true,
      autoSignIn: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
    },
    user: {
      additionalFields: {
        role: {
          type: 'string',
          required: false,
          defaultValue: 'USER',
          // Security: prevent users from self-assigning ADMIN/EDITOR during sign-up
          input: false,
        },
      },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7, // 7 days
      updateAge: 60 * 60 * 24, // refresh daily
      cookieCache: {
        enabled: true,
        maxAge: 60 * 5, // 5 minutes
      },
    },
    advanced: {
      useSecureCookies: isProduction,
      defaultCookieAttributes: {
        httpOnly: true,
        secure: isProduction,
        sameSite: isProduction ? 'none' : 'lax',
        path: '/',
      },
    },
    plugins: [
      // Enables `Authorization: Bearer <token>` alongside cookies for Expo React Native clients
      bearer(),
    ],
  });
}

export const auth = createBetterAuth();

export type FolioPressAuth = typeof auth;
export type FolioPressSession = typeof auth.$Infer.Session;
