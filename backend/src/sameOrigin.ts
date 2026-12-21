/**
 * Same-origin guard for state-changing requests. It relies on browser-supplied
 * Origin / Sec-Fetch-Site headers and the request Host, honoring the first
 * X-Forwarded-Proto value from the reverse proxy so HTTPS production origins match.
 * Non-browser clients that omit Origin and Sec-Fetch-Site remain allowed.
 */
export interface SameOriginRequestInfo {
  method: string;
  protocol: string;
  headers: {
    host?: string | string[];
    origin?: string | string[];
    'sec-fetch-site'?: string | string[];
    'x-forwarded-proto'?: string | string[];
  };
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export const CROSS_ORIGIN_REJECTION_DETAIL = 'Cross-origin request rejected';

export function isSameOriginRequest(request: SameOriginRequestInfo): boolean {
  if (!requiresSameOriginCheck(request.method)) {
    return true;
  }

  const fetchSite = readHeader(request.headers['sec-fetch-site'])?.toLowerCase();
  if (fetchSite !== undefined && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    return false;
  }

  const origin = readHeader(request.headers.origin);
  if (origin === undefined) {
    return true;
  }

  const expectedOrigin = getExpectedOrigin(request);
  if (expectedOrigin === null) {
    return false;
  }

  try {
    return new URL(origin).origin === expectedOrigin;
  } catch {
    return false;
  }
}

export function requiresSameOriginCheck(method: string): boolean {
  return !SAFE_METHODS.has(method.toUpperCase());
}

export function getExpectedOrigin(
  request: Pick<SameOriginRequestInfo, 'protocol' | 'headers'>,
): string | null {
  const host = readHeader(request.headers.host);
  if (host === undefined) {
    return null;
  }

  try {
    return new URL(`${resolveProtocol(request)}://${host}`).origin;
  } catch {
    return null;
  }
}

function resolveProtocol(
  request: Pick<SameOriginRequestInfo, 'protocol' | 'headers'>,
): 'http' | 'https' {
  const forwarded = readHeader(request.headers['x-forwarded-proto']);
  const forwardedProtocol = forwarded?.split(',')[0]?.trim().toLowerCase();
  if (forwardedProtocol === 'http' || forwardedProtocol === 'https') {
    return forwardedProtocol;
  }
  return request.protocol.toLowerCase() === 'https' ? 'https' : 'http';
}

function readHeader(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  const trimmed = raw?.trim();
  return trimmed ? trimmed : undefined;
}
