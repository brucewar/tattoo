import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../apps/server/src/config';
import { resolve } from 'node:path';

const valid = {
  DATABASE_URL: 'postgresql://tattoo:test@localhost/tattoo_test',
  APP_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
};

describe('部署配置', () => {
  it('主来源始终可信，未配置或清空额外来源兼容单来源部署', () => {
    expect(loadConfig(valid).TRUSTED_APP_ORIGINS).toEqual(['http://localhost:8080']);
    for (const additional of [undefined, '', '   ']) {
      const config = loadConfig({
        ...valid,
        APP_ORIGIN: 'http://tattoo.example:9473',
        APP_ADDITIONAL_ORIGINS: additional,
      });
      expect(config.TRUSTED_APP_ORIGINS).toEqual(['http://tattoo.example:9473']);
      expect(config.COOKIE_SECURE).toBe(false);
    }
  });
  it('显式来源规范化并去重，保留主来源与局域网端口', () => {
    const config = loadConfig({
      ...valid,
      APP_ORIGIN: 'HTTP://TATTOO.EXAMPLE:9473/',
      APP_ADDITIONAL_ORIGINS:
        ' http://192.168.1.20:9473/, http://TATTOO.EXAMPLE:9473, http://192.168.1.20:9473 ',
    });
    expect(config.APP_ORIGIN).toBe('http://tattoo.example:9473');
    expect(config.TRUSTED_APP_ORIGINS).toEqual([
      'http://tattoo.example:9473',
      'http://192.168.1.20:9473',
    ]);
    expect(
      loadConfig({
        ...valid,
        APP_ORIGIN: 'http://EXAMPLE.com:80/',
        APP_ADDITIONAL_ORIGINS: 'http://example.com',
      }).TRUSTED_APP_ORIGINS,
    ).toEqual(['http://example.com']);
  });
  it.each([
    'not-a-url',
    'ftp://example.com',
    'http://user:must-not-leak@example.com',
    'http://@example.com',
    'http://example.com/path',
    'http://example.com?query=yes',
    'http://example.com#section',
    'http://example.com?',
    'http://example.com#',
    'http://*.example.com',
    '*',
    'http://example.com\\',
    'http://exa\tmple.com',
    'http://example.com,',
  ])('额外来源拒绝非精确来源 %j', (additional) => {
    expect(() => loadConfig({ ...valid, APP_ADDITIONAL_ORIGINS: additional })).toThrow(
      'APP_ADDITIONAL_ORIGINS',
    );
  });
  it('主来源同样拒绝通配符，配置错误不显示额外来源中的凭据', () => {
    expect(() => loadConfig({ ...valid, APP_ORIGIN: 'http://*.example.com' })).toThrow(
      'APP_ORIGIN',
    );
    try {
      loadConfig({
        ...valid,
        APP_ADDITIONAL_ORIGINS: 'http://user:must-not-leak@example.com',
      });
    } catch (error) {
      expect(String(error)).not.toContain('must-not-leak');
    }
  });
  it('额外来源可混合协议，保留默认 Cookie 标志和显式覆盖以供按请求选择', () => {
    for (const [primary, additional] of [
      ['https://example.com', 'http://192.168.1.20:9473'],
      ['http://192.168.1.20:9473', 'https://example.com'],
    ])
      expect(
        loadConfig({ ...valid, APP_ORIGIN: primary, APP_ADDITIONAL_ORIGINS: additional })
          .TRUSTED_APP_ORIGINS,
      ).toEqual([primary, additional]);
    const defaultSecure = loadConfig({ ...valid, APP_ORIGIN: 'https://example.com' });
    expect(defaultSecure.COOKIE_SECURE).toBe(true);
    expect(defaultSecure.COOKIE_SECURE_EXPLICIT).toBeUndefined();
    expect(loadConfig({ ...valid, COOKIE_SECURE: 'true' }).COOKIE_SECURE_EXPLICIT).toBe(true);
    expect(loadConfig({ ...valid, COOKIE_SECURE: 'false' }).COOKIE_SECURE_EXPLICIT).toBe(false);
    const secure = {
      ...valid,
      APP_ORIGIN: 'https://example.com',
      APP_ADDITIONAL_ORIGINS: 'https://nas.example.com',
    };
    expect(loadConfig(secure).TRUSTED_APP_ORIGINS).toEqual([
      'https://example.com',
      'https://nas.example.com',
    ]);
    expect(loadConfig(secure).COOKIE_SECURE).toBe(true);
    expect(() => loadConfig({ ...secure, COOKIE_SECURE: 'false' })).toThrow('Secure');
    expect(() =>
      loadConfig({
        ...valid,
        APP_ORIGIN: 'http://192.168.1.20:9473',
        APP_ADDITIONAL_ORIGINS: 'https://example.com',
        COOKIE_SECURE: 'false',
      }),
    ).toThrow('Secure');
  });
  it('隔离 HTTP 测试可显式只监听环回，生产与默认容器监听保持不变', () => {
    expect(loadConfig(valid).TEST_BIND_LOOPBACK).toBe(false);
    expect(
      loadConfig({ ...valid, NODE_ENV: 'test', TEST_BIND_LOOPBACK: 'true' }).TEST_BIND_LOOPBACK,
    ).toBe(true);
    expect(() =>
      loadConfig({ ...valid, NODE_ENV: 'production', TEST_BIND_LOOPBACK: 'true' }),
    ).toThrow('TEST_BIND_LOOPBACK');
  });
  it('资料抓取测试例外只允许 test 环境的精确 HTTP 环回来源', () => {
    expect(
      loadConfig({ ...valid, NODE_ENV: 'test', SOURCES_TEST_ORIGIN: 'http://127.0.0.1:8099' })
        .SOURCES_TEST_ORIGIN,
    ).toBe('http://127.0.0.1:8099');
    for (const settings of [
      { NODE_ENV: 'production', SOURCES_TEST_ORIGIN: 'http://127.0.0.1:8099' },
      { NODE_ENV: 'test', SOURCES_TEST_ORIGIN: 'http://169.254.169.254' },
      { NODE_ENV: 'test', SOURCES_TEST_ORIGIN: 'http://127.0.0.1:8099/path' },
      { NODE_ENV: 'test', SOURCES_TEST_ORIGIN: 'http://user:secret@127.0.0.1:8099' },
    ])
      expect(() => loadConfig({ ...valid, ...settings })).toThrow('SOURCES_TEST_ORIGIN');
  });
  it('相对素材路径固定在仓库根目录，不依赖 workspace 启动目录', () => {
    expect(loadConfig({ ...valid, STORAGE_PATH: './data/assets' }).STORAGE_PATH).toBe(
      resolve(__dirname, '../../data/assets'),
    );
  });
  it('没有加密主密钥时拒绝启动，并且错误不泄漏其他配置值', () => {
    expect(() =>
      loadConfig({ DATABASE_URL: 'postgresql://tattoo:private-password@localhost/db' }),
    ).toThrow('APP_ENCRYPTION_KEY');
    try {
      loadConfig({ DATABASE_URL: 'private-connection-secret' });
    } catch (error) {
      expect(String(error)).not.toContain('private-connection-secret');
    }
  });
  it('允许初始化后移除初始密码，远程写入默认关闭', () => {
    const config = loadConfig(valid);
    expect(config.ADMIN_PASSWORD).toBeUndefined();
    expect(loadConfig({ ...valid, ADMIN_PASSWORD: '' }).ADMIN_PASSWORD).toBeUndefined();
    expect(config.REMOTE_WRITES_ENABLED).toBe(false);
    expect(config).not.toHaveProperty('REDIS_URL');
  });
  it('生产环境不能通过模拟开关转发凭证到任意域名', () => {
    expect(() =>
      loadConfig({
        ...valid,
        NODE_ENV: 'production',
        ALLOW_MOCK_WECHAT: 'true',
        WECHAT_API_BASE: 'http://localhost:9000',
      }),
    ).toThrow('test');
    expect(
      loadConfig({
        ...valid,
        NODE_ENV: 'test',
        ALLOW_MOCK_WECHAT: 'true',
        WECHAT_API_BASE: 'http://localhost:9000',
      }).WECHAT_API_BASE,
    ).toBe('http://localhost:9000');
  });
  it('来源不能带路径或凭证，HTTPS 自动开启安全 Cookie', () => {
    expect(() => loadConfig({ ...valid, APP_ORIGIN: 'https://example.com/extra' })).toThrow(
      'APP_ORIGIN',
    );
    expect(() =>
      loadConfig({ ...valid, APP_ORIGIN: 'https://example.com', COOKIE_SECURE: 'false' }),
    ).toThrow('Secure');
    expect(loadConfig({ ...valid, APP_ORIGIN: 'https://example.com' }).COOKIE_SECURE).toBe(true);
  });
});
