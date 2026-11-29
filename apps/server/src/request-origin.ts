import type { Request } from 'express';
import ipaddr from 'ipaddr.js';
import type { Config } from './config';

type OriginRequest = Pick<Request, 'headers' | 'protocol'>;
type OriginConfig = Pick<Config, 'TRUSTED_APP_ORIGINS'>;

function serializedOrigin(value: unknown): URL | null {
  if (typeof value !== 'string') return null;
  try {
    const origin = new URL(value);
    return ['http:', 'https:'].includes(origin.protocol) && origin.origin === value ? origin : null;
  } catch {
    return null;
  }
}

function localAddress(hostname: string): boolean {
  if (hostname === 'localhost') return true;
  const address = hostname.startsWith('[') ? hostname.slice(1, -1) : hostname;
  try {
    return ['private', 'loopback', 'uniqueLocal'].includes(ipaddr.process(address).range());
  } catch {
    return false;
  }
}

export function trustedRequestOrigin(request: OriginRequest, config: OriginConfig): URL | null {
  const origin = serializedOrigin(request.headers.origin);
  if (!origin) return null;
  if (config.TRUSTED_APP_ORIGINS.includes(origin.origin)) return origin;

  // Direct LAN access must agree with the actual connection and Host. Forwarded
  // headers and arbitrary hostnames are never evidence for this automatic path.
  if (!localAddress(origin.hostname) || !['http', 'https'].includes(request.protocol)) return null;
  if (origin.protocol !== `${request.protocol}:`) return null;
  const host = request.headers.host;
  if (
    typeof host !== 'string' ||
    !host ||
    /[\u0000-\u0020\u007f\\/@?#,]/.test(host) ||
    host.endsWith(':')
  )
    return null;
  try {
    return new URL(`${request.protocol}://${host}`).host === origin.host ? origin : null;
  } catch {
    return null;
  }
}

export function requestCookieSecure(
  request: OriginRequest,
  config: Pick<Config, 'TRUSTED_APP_ORIGINS' | 'COOKIE_SECURE' | 'COOKIE_SECURE_EXPLICIT'>,
): boolean {
  if (config.COOKIE_SECURE_EXPLICIT === true) return true;
  const origin = trustedRequestOrigin(request, config);
  return origin ? origin.protocol === 'https:' : config.COOKIE_SECURE;
}
