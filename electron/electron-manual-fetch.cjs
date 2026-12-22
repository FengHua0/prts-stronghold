'use strict';
const { net } = require('electron');
const { Readable } = require('node:stream');

function electronFetch(url, init) {
  if (init?.redirect !== 'manual') return net.fetch(url, init);

  // 票据 GET 即可能计次。每跳只发一次，不能先试 net.fetch 再重发。
  return new Promise((resolve, reject) => {
    const { signal, method = 'GET' } = init;
    signal?.throwIfAborted();
    const request = net.request({
      url, method, redirect: 'manual', headers: Object.fromEntries(new Headers(init.headers)),
    });
    let incoming;

    function cleanup() {
      signal?.removeEventListener('abort', onAbort);
      request.off('redirect', onRedirect);
      request.off('response', onResponse);
      request.off('error', onError);
    }
    function onError(error) {
      if (incoming) return incoming.destroy(error);
      cleanup();
      reject(error);
    }
    function onAbort() {
      if (!incoming) request.abort();
      onError(signal.reason);
    }
    function respond(status, rawHeaders, location) {
      const headers = new Headers();
      try {
        for (const [name, value] of Object.entries(rawHeaders)) {
          for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item);
        }
        if (location) headers.set('location', location);
      } catch (error) {
        if (incoming) incoming.destroy();
        reject(error);
        return;
      }
      const body = incoming ? Readable.toWeb(incoming, { strategy: { highWaterMark: 1 } }) : null;
      resolve({ ok: status >= 200 && status < 300, status, headers, body });
    }
    function onRedirect(status, _method, redirectUrl, headers) {
      respond(status, headers, redirectUrl);
      request.abort();
      cleanup();
    }
    function onResponse(message) {
      incoming = message;
      // ClientRequest 的写端可能先 close。以响应流结束为准，cancel 也要停掉网络读取。
      incoming.once('close', () => {
        if (!incoming.readableEnded) request.abort();
        cleanup();
      });
      respond(message.statusCode, message.headers);
    }
    request.once('error', onError);
    request.once('redirect', onRedirect);
    request.once('response', onResponse);
    signal?.addEventListener('abort', onAbort, { once: true });
    request.end();
  });
}

module.exports = { electronFetch };
