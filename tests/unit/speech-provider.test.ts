import { describe, expect, it, vi } from 'vitest';
import { SpeechProvider } from '../../apps/server/src/ai/speech-provider';

describe('抖音配音服务', () => {
  it('以独立模型、音色和当前口播请求 MP3，并接受带 ID3 标签的结果', async () => {
    const bytes = Buffer.concat([
      Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 4]),
      Buffer.alloc(4),
      Buffer.from([0xff, 0xfb, 0x90, 0x64]),
      Buffer.alloc(413),
    ]);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(bytes));
    const provider = new SpeechProvider(
      'https://speech.example/v1',
      'speech-cn',
      '中文音色',
      'test-key',
      fetcher,
    );
    const text = '这是我改过的口播。';
    expect(await provider.synthesize(text)).toEqual(bytes);
    const [url, options] = fetcher.mock.calls[0]!;
    expect(url).toBe('https://speech.example/v1/audio/speech');
    expect(options).toMatchObject({
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: 'Bearer test-key' },
    });
    expect(JSON.parse(String(options?.body))).toEqual({
      model: 'speech-cn',
      voice: '中文音色',
      input: text,
      response_format: 'mp3',
    });
  });

  it('拒绝错误、超大或无声学数据的响应，服务商错误正文不会暴露', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('test-secret', { status: 403 }))
      .mockResolvedValueOnce(new Response('{"error":"not audio"}'))
      .mockResolvedValueOnce(
        new Response('x', { headers: { 'Content-Length': String(17 * 1024 * 1024) } }),
      );
    const provider = new SpeechProvider('https://speech.example/v1', 'tts', 'voice', '', fetcher);
    await expect(provider.synthesize('测试')).rejects.toThrow(
      '语音服务拒绝访问，请检查 API Key 和模型权限',
    );
    await expect(provider.synthesize('测试')).rejects.toThrow('未返回有效的 MP3');
    await expect(provider.synthesize('测试')).rejects.toThrow('超出');
    expect(fetcher.mock.calls[0]![1]?.headers).not.toHaveProperty('Authorization');
  });
});
