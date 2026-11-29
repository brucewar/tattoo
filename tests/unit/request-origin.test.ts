import type { Request } from 'express';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../apps/server/src/config';
import { requestCookieSecure, trustedRequestOrigin } from '../../apps/server/src/request-origin';

const deployment = {
  DATABASE_URL: 'postgresql://tattoo:test@localhost/tattoo_test',
  APP_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
};
function request(origin: string, host: string, protocol = 'http') {
  return { headers: { origin, host }, protocol } as Pick<Request, 'headers' | 'protocol'>;
}

describe('按已验证请求来源选择安全 Cookie', () => {
  it('HTTPS DDNS 的默认 Secure 不强迫直接 HTTP LAN 使用 Secure Cookie', () => {
    const config = loadConfig({ ...deployment, APP_ORIGIN: 'https://tattoo.example' });
    expect(config.COOKIE_SECURE).toBe(true);
    const lan = request('http://192.168.1.20:9473', '192.168.1.20:9473');
    expect(trustedRequestOrigin(lan, config)?.origin).toBe('http://192.168.1.20:9473');
    expect(requestCookieSecure(lan, config)).toBe(false);
    const proxied = request('https://tattoo.example', 'internal-proxy:3000');
    expect(trustedRequestOrigin(proxied, config)?.origin).toBe('https://tattoo.example');
    expect(requestCookieSecure(proxied, config)).toBe(true);
  });
  it('HTTP 主来源和 HTTPS 额外来源分别按自身协议设置标志', () => {
    const config = loadConfig({
      ...deployment,
      APP_ORIGIN: 'http://tattoo.example:9473',
      APP_ADDITIONAL_ORIGINS: 'https://secure.example.com',
    });
    expect(config.COOKIE_SECURE).toBe(false);
    expect(
      requestCookieSecure(request('http://tattoo.example:9473', 'internal:3000'), config),
    ).toBe(false);
    expect(
      requestCookieSecure(request('https://secure.example.com', 'internal:3000'), config),
    ).toBe(true);
  });
  it('HTTPS 直连始终 Secure，HTTP 的显式 true 仍可强制 Secure', () => {
    const lan = request('http://192.168.1.20:9473', '192.168.1.20:9473');
    const explicitTrue = loadConfig({ ...deployment, COOKIE_SECURE: 'true' });
    expect(requestCookieSecure(lan, explicitTrue)).toBe(true);
    const explicitFalse = loadConfig({ ...deployment, COOKIE_SECURE: 'false' });
    expect(requestCookieSecure(lan, explicitFalse)).toBe(false);
    const directTls = request('https://192.168.1.20:9473', '192.168.1.20:9473', 'https');
    expect(requestCookieSecure(directTls, explicitFalse)).toBe(true);
  });
  it('非规范、无效来源和伪造 Host 无法用于请求授权或降低默认 HTTPS 标志', () => {
    const config = loadConfig({ ...deployment, APP_ORIGIN: 'https://tattoo.example' });
    const mismatched = request('http://192.168.1.20:9473', 'evil.example');
    expect(trustedRequestOrigin(mismatched, config)).toBeNull();
    expect(requestCookieSecure(mismatched, config)).toBe(true);
    const malformed = request('http://192.168.1.20:9473/', '192.168.1.20:9473');
    expect(trustedRequestOrigin(malformed, config)).toBeNull();
    expect(requestCookieSecure(malformed, config)).toBe(true);
  });
});
