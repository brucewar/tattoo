// The isolated browser-test Worker keeps the production request builder and signer.
// Only the network hop is redirected to the test harness's loopback HTTP server.
const origin = new URL(process.env.TATTOO_E2E_ZHIHU_ORIGIN);
if (process.env.NODE_ENV !== 'test' || origin.hostname !== '127.0.0.1')
  throw new Error('知乎模拟传输仅限本地测试');

const nativeFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.origin === 'https://openapi.zhihu.com')
    return nativeFetch(new URL('/__zhihu' + url.pathname + url.search, origin), init);
  if (/(^|\.)(zhihu\.com|zhimg\.com|aliyuncs\.com)$/.test(url.hostname))
    throw new Error('知乎端到端测试收到了未模拟的远程请求');
  return nativeFetch(input, init);
};
