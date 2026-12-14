import { AiProviderError, responseBytes } from './provider';

const maxAudioBytes = 16 * 1024 * 1024;

function hasMp3Frame(bytes: Buffer): boolean {
  let start = 0;
  if (bytes.toString('ascii', 0, 3) === 'ID3') {
    if (bytes.length < 10) return false;
    // An ID3v2 tag stores its payload length in four seven-bit bytes.
    const size = bytes.subarray(6, 10);
    if (size.some((byte) => byte > 127)) return false;
    start = 10 + size.reduce((value, byte) => value * 128 + byte, 0);
    if (bytes[3] === 4 && (bytes[5]! & 0x10) !== 0) start += 10;
  }
  // Match the 11-bit sync word and Layer III bits for any MPEG version.
  return start + 4 < bytes.length && bytes[start] === 0xff && (bytes[start + 1]! & 0xe6) === 0xe2;
}

export class SpeechProvider {
  readonly #apiKey: string;

  constructor(
    private readonly baseUrl: string,
    readonly model: string,
    readonly voice: string,
    apiKey: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {
    this.#apiKey = apiKey;
  }

  async synthesize(text: string, signal?: AbortSignal): Promise<Buffer> {
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(120_000);
    let response: Response;
    try {
      response = await this.fetcher(this.baseUrl + '/audio/speech', {
        method: 'POST',
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'audio/mpeg',
          ...(this.#apiKey ? { Authorization: 'Bearer ' + this.#apiKey } : {}),
        },
        body: JSON.stringify({
          model: this.model,
          voice: this.voice,
          input: text,
          response_format: 'mp3',
        }),
      });
      if (response.ok) {
        const bytes = await responseBytes(response, maxAudioBytes);
        if (!hasMp3Frame(bytes)) throw new AiProviderError('语音服务未返回有效的 MP3 音频');
        return bytes;
      }
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof AiProviderError) throw error;
      throw new AiProviderError('语音服务连接中断或超时，请检查服务地址和网络后重试');
    }

    await response.body?.cancel().catch(() => undefined);
    if (response.status === 401 || response.status === 403)
      throw new AiProviderError('语音服务拒绝访问，请检查 API Key 和模型权限');
    if (response.status === 429)
      throw new AiProviderError('语音服务限流或额度不足，请检查额度后重试');
    throw new AiProviderError(
      `语音服务返回 HTTP ${response.status}，请检查服务地址、模型和音色名称`,
    );
  }
}
