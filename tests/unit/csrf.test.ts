import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../apps/server/src/config';
import { CsrfGuard } from '../../apps/server/src/csrf.guard';

const primary = 'http://tattoo.example:9473';
const additional = 'http://192.168.1.20:9473';
const deployment = {
  DATABASE_URL: 'postgresql://tattoo:test@localhost/tattoo_test',
  APP_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  APP_ORIGIN: primary,
  APP_ADDITIONAL_ORIGINS: additional,
};

function context(
  method: string,
  headers: Record<string, string | string[] | undefined>,
  protocol = 'http',
) {
  return {
    switchToHttp: () => ({ getRequest: () => ({ method, headers, protocol }) }),
  } as ExecutionContext;
}

describe('工作台写请求来源', () => {
  it('局域网 IP 无需登记，直接同源工作台可以登录操作', () => {
    const { APP_ADDITIONAL_ORIGINS: _additional, ...singleOrigin } = deployment;
    const guard = new CsrfGuard(loadConfig(singleOrigin));
    expect(
      guard.canActivate(
        context('POST', {
          origin: additional,
          host: '192.168.1.20:9473',
          'x-tattoo-request': '1',
        }),
      ),
    ).toBe(true);
  });
  it.each([
    '10.0.0.2:9473',
    '172.16.0.2:9473',
    '172.31.255.254:9473',
    '192.168.1.20:9473',
    '127.0.0.1:9473',
    '127.3.2.1:9473',
    'localhost:9473',
    '[::1]:9473',
    '[fd12:3456::2]:9473',
    '[::ffff:c0a8:114]:9473',
  ])('自动接受未登记但实际直连同源的私网或环回地址 %s', (host) => {
    const { APP_ADDITIONAL_ORIGINS: _additional, ...singleOrigin } = deployment;
    const guard = new CsrfGuard(loadConfig(singleOrigin));
    for (const protocol of ['http', 'https'])
      expect(
        guard.canActivate(
          context(
            'POST',
            { origin: `${protocol}://${host}`, host, 'x-tattoo-request': '1' },
            protocol,
          ),
        ),
      ).toBe(true);
  });
  it.each([
    'http://192.168.1.20:9473/',
    'http://192.168.1.20:9473?',
    'http://192.168.1.20:9473#',
    'http://user@192.168.1.20:9473',
    'HTTP://192.168.1.20:9473',
    'http://192.168.1.20:09473',
    ' http://192.168.1.20:9473',
    'http://192.168.1.20:9473, http://192.168.1.20:9473',
    'null',
  ])('自动路径只接受规范序列化 Origin %j', (origin) => {
    const guard = new CsrfGuard(loadConfig({ ...deployment, APP_ADDITIONAL_ORIGINS: '' }));
    expect(() =>
      guard.canActivate(
        context('POST', { origin, host: '192.168.1.20:9473', 'x-tattoo-request': '1' }),
      ),
    ).toThrow(ForbiddenException);
  });
  it.each([
    undefined,
    '192.168.1.21:9473',
    '192.168.1.20:9474',
    'tattoo.example:9473',
    '192.168.1.20:9473/path',
    'user@192.168.1.20:9473',
    '192.168.1.20:9473,192.168.1.20:9473',
    '192.168.1.20:9473\t',
    ['192.168.1.20:9473'],
  ])('自动路径不接受缺失、不同端口或非法 Host %j', (host) => {
    const guard = new CsrfGuard(loadConfig({ ...deployment, APP_ADDITIONAL_ORIGINS: '' }));
    expect(() =>
      guard.canActivate(context('POST', { origin: additional, host, 'x-tattoo-request': '1' })),
    ).toThrow(ForbiddenException);
  });
  it.each([
    '8.8.8.8:9473',
    '100.64.0.1:9473',
    '169.254.1.2:9473',
    '172.32.0.1:9473',
    '0.0.0.0:9473',
    'foreign.example:9473',
    '192.168.1.20.nip.io:9473',
    'child.localhost:9473',
    '[2001:4860:4860::8888]:9473',
    '[fe80::1]:9473',
    '[::ffff:808:808]:9473',
  ])('同名 Host 也不能自动授权公共、链路本地或任意域名 %s', (host) => {
    const guard = new CsrfGuard(loadConfig({ ...deployment, APP_ADDITIONAL_ORIGINS: '' }));
    expect(() =>
      guard.canActivate(
        context('POST', { origin: `http://${host}`, host, 'x-tattoo-request': '1' }),
      ),
    ).toThrow(ForbiddenException);
  });
  it('自动路径不信任转发头或主来源协议来伪装实际连接', () => {
    const guard = new CsrfGuard(loadConfig({ ...deployment, APP_ADDITIONAL_ORIGINS: '' }));
    expect(() =>
      guard.canActivate(
        context('POST', {
          origin: 'https://192.168.1.20:9473',
          host: '192.168.1.20:9473',
          'x-forwarded-proto': 'https',
          'x-tattoo-request': '1',
        }),
      ),
    ).toThrow(ForbiddenException);
    expect(() =>
      guard.canActivate(
        context('POST', {
          origin: additional,
          host: 'foreign.example:9473',
          'x-forwarded-host': '192.168.1.20:9473',
          'x-tattoo-request': '1',
        }),
      ),
    ).toThrow(ForbiddenException);
    expect(() =>
      guard.canActivate(context('POST', { origin: additional, host: '192.168.1.20:9473' })),
    ).toThrow(ForbiddenException);
  });
  it('DDNS 和明确配置的局域网来源均允许同源工作台请求', () => {
    const guard = new CsrfGuard(loadConfig(deployment));
    for (const origin of [primary, additional]) {
      expect(guard.canActivate(context('POST', { origin, 'x-tattoo-request': '1' }))).toBe(true);
    }
  });
  it('所有写方法都要求可信来源和明确请求头', () => {
    const guard = new CsrfGuard(loadConfig(deployment));
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      for (const origin of [primary, additional]) {
        expect(guard.canActivate(context(method, { origin, 'x-tattoo-request': '1' }))).toBe(true);
        for (const marker of [undefined, '0', ['1', '1']])
          expect(() =>
            guard.canActivate(context(method, { origin, 'x-tattoo-request': marker })),
          ).toThrow(ForbiddenException);
      }
    }
  });
  it.each([
    undefined,
    'null',
    ['http://tattoo.example:9473'],
    'https://foreign.example',
    'http://192.168.1.21:9473',
    'http://192.168.1.20:9474',
    'https://tattoo.example:9473',
    'http://tattoo.example:9473.evil.example',
    'http://tattoo.example:9473/path',
    'http://tattoo.example:9473, http://192.168.1.20:9473',
  ])('未列入的来源即使带可信 Host 或转发头仍拒绝 %j', (origin) => {
    const guard = new CsrfGuard(loadConfig(deployment));
    expect(() =>
      guard.canActivate(
        context('POST', {
          origin,
          'x-tattoo-request': '1',
          host: 'tattoo.example:9473',
          'x-forwarded-host': 'tattoo.example:9473',
          'x-forwarded-proto': 'http',
        }),
      ),
    ).toThrow(ForbiddenException);
  });
  it('没有显式配置时不因为是私网地址而放行', () => {
    const { APP_ADDITIONAL_ORIGINS: _additional, ...singleOrigin } = deployment;
    const guard = new CsrfGuard(loadConfig(singleOrigin));
    expect(() =>
      guard.canActivate(context('POST', { origin: additional, 'x-tattoo-request': '1' })),
    ).toThrow(ForbiddenException);
  });
  it('只读方法保持原有行为', () => {
    const guard = new CsrfGuard(loadConfig(deployment));
    for (const method of ['GET', 'HEAD', 'OPTIONS'])
      expect(guard.canActivate(context(method, { origin: 'https://foreign.example' }))).toBe(true);
  });
});
