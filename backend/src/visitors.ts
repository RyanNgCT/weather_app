import { createHash, randomBytes } from 'node:crypto';
import {
  parse as parseCookie,
  serialize as serializeCookie,
  type CookieSerializeOptions,
} from 'cookie';
import type { Request, RequestHandler } from 'express';
import {
  createVisitor,
  findVisitorByTokenHash,
  pruneExpiredVisitors,
  touchVisitorLastUsedAt,
} from './db.js';
import { logger } from './logger.js';

/**
 * Anonymous browser sessions last 90 days, sliding from the last valid use.
 * Every valid resolution updates both the visitor's `last_used_at` and the
 * cookie's Max-Age. Expired tokens are treated as absent and start a new visitor.
 */
export const SESSION_TTL_SECONDS = 90 * 24 * 60 * 60;
export const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000;

export const PRODUCTION_SESSION_COOKIE = '__Host-weather-visitor';
export const DEVELOPMENT_SESSION_COOKIE = 'weather-visitor';
export const VISITOR_PRUNE_INTERVAL_MS = 60 * 60 * 1000;

const SESSION_TOKEN_BYTES = 32;
const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

let lastVisitorPruneAttemptAt: number | undefined;

/** Test hook to make the once-per-process-hour prune throttle deterministic. */
export function resetVisitorPruneThrottle(): void {
  lastVisitorPruneAttemptAt = undefined;
}

declare module 'express-serve-static-core' {
  interface Request {
    visitorId?: number;
  }
}

export interface SessionMiddlewareOptions {
  isProduction?: boolean;
  now?: () => Date;
}

export function isProductionEnvironment(): boolean {
  return process.env.NODE_ENV === 'production';
}

export function getSessionCookieName(isProduction: boolean): string {
  return isProduction ? PRODUCTION_SESSION_COOKIE : DEVELOPMENT_SESSION_COOKIE;
}

export function getSessionCookieOptions(isProduction: boolean): CookieSerializeOptions {
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  };
}

export function serializeSessionCookie(token: string, isProduction: boolean): string {
  return serializeCookie(
    getSessionCookieName(isProduction),
    token,
    getSessionCookieOptions(isProduction),
  );
}

export function generateSessionToken(): string {
  return randomBytes(SESSION_TOKEN_BYTES).toString('base64url');
}

export function isValidSessionToken(value: unknown): value is string {
  if (typeof value !== 'string' || !SESSION_TOKEN_PATTERN.test(value)) {
    return false;
  }
  const decoded = Buffer.from(value, 'base64url');
  return decoded.length === SESSION_TOKEN_BYTES && decoded.toString('base64url') === value;
}

export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** Reads only the active environment's cookie name and rejects malformed tokens. */
export function readSessionToken(
  cookieHeader: string | undefined,
  isProduction: boolean,
): string | null {
  if (!cookieHeader) {
    return null;
  }
  const cookies = parseCookie(cookieHeader);
  const token = cookies[getSessionCookieName(isProduction)];
  return isValidSessionToken(token) ? token : null;
}

export function isSessionExpired(lastUsedAt: string, now: Date): boolean {
  const lastUsed = Date.parse(lastUsedAt);
  if (Number.isNaN(lastUsed)) {
    return true;
  }
  return now.getTime() - lastUsed >= SESSION_TTL_MS;
}

/**
 * Resolves the anonymous visitor for a request, persists it in the database,
 * attaches the validated visitor id to the request, and sets/refreshes the cookie.
 * Never logs cookies, tokens, or hashes.
 */
export function createSessionMiddleware(options: SessionMiddlewareOptions = {}): RequestHandler {
  const isProduction = options.isProduction ?? isProductionEnvironment();
  const now = options.now ?? (() => new Date());

  return async (request, response, next) => {
    try {
      const currentTime = now();
      const timestamp = currentTime.toISOString();
      await pruneExpiredVisitorsIfDue(currentTime);
      const presentedToken = readSessionToken(request.headers.cookie, isProduction);
      let visitorId: number;
      let activeToken: string;

      if (presentedToken) {
        const visitor = await findVisitorByTokenHash(hashSessionToken(presentedToken));
        if (visitor && !isSessionExpired(visitor.lastUsedAt, currentTime)) {
          await touchVisitorLastUsedAt(visitor.id, timestamp);
          visitorId = visitor.id;
          activeToken = presentedToken;
        } else {
          ({ visitorId, token: activeToken } = await issueNewSession(timestamp));
        }
      } else {
        ({ visitorId, token: activeToken } = await issueNewSession(timestamp));
      }

      request.visitorId = visitorId;
      response.append('Set-Cookie', serializeSessionCookie(activeToken, isProduction));
      next();
    } catch (error) {
      next(error);
    }
  };
}

async function pruneExpiredVisitorsIfDue(currentTime: Date): Promise<void> {
  const nowMs = currentTime.getTime();
  if (
    lastVisitorPruneAttemptAt !== undefined &&
    nowMs - lastVisitorPruneAttemptAt < VISITOR_PRUNE_INTERVAL_MS
  ) {
    return;
  }
  lastVisitorPruneAttemptAt = nowMs;
  try {
    await pruneExpiredVisitors(new Date(nowMs - SESSION_TTL_MS));
  } catch (error) {
    logger.warn({ err: error }, 'expired visitor cleanup failed');
  }
}

async function issueNewSession(timestamp: string): Promise<{ visitorId: number; token: string }> {
  const token = generateSessionToken();
  const visitor = await createVisitor(hashSessionToken(token), timestamp);
  return { visitorId: visitor.id, token };
}

export function getVisitorId(request: Request): number {
  if (typeof request.visitorId !== 'number') {
    throw new Error('Visitor session has not been resolved');
  }
  return request.visitorId;
}
