// Only the main process can ask the active watcher for an OCR frame.
// A separate local pipe prevents raw pixels from entering the JSON state or logs.
const { randomBytes } = require('node:crypto');
const net = require('node:net');
const path = require('node:path');

function captureLibrary(app, resources = process.resourcesPath) {
  return app?.isPackaged
    ? path.join(resources, 'capture', 'window-capture.dll')
    : path.resolve(__dirname, '..', 'work', 'windows-capture', 'window-capture.dll');
}

function requestWindowFrame(proc, { generation, preview = false, manual = false }, isCurrent, timeout = 2200) {
  let cancel = () => {};
  const promise = new Promise((resolve) => {
    if (!Number.isInteger(generation) || generation < 1 || !proc?.stdin?.writable) return resolve(null);
    const framePipe = randomBytes(16).toString('hex');
    const server = net.createServer();
    const max = 12 + (preview ? 320 * 180 : 1920 * 1080) * 4;
    let peer;
    let done = false;
    const timer = setTimeout(() => finish(null), timeout);
    timer.unref?.();
    function finish(result) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      peer?.destroy();
      server.close();
      resolve(result && isCurrent() ? result : null);
    }
    cancel = () => finish(null);
    server.once('error', cancel);
    server.on('connection', (socket) => {
      if (done || peer) return socket.destroy();
      peer = socket;
      const chunks = [];
      let length = 0;
      socket.on('data', (part) => {
        length += part.length;
        if (length > max) return cancel();
        chunks.push(part);
      });
      socket.once('error', cancel);
      socket.once('close', cancel);
      socket.once('end', () => {
        if (done || length < 12) return cancel();
        const bytes = Buffer.concat(chunks, length);
        const width = bytes.readInt32LE(4);
        const height = bytes.readInt32LE(8);
        if (bytes.readInt32LE(0) !== generation || width < 1 || height < 1 ||
            width > (preview ? 320 : 1920) || height > (preview ? 180 : 1080) ||
            length !== 12 + width * height * 4) return cancel();
        finish({ bgra: bytes.subarray(12), size: { width, height } });
      });
    });
    server.listen('\\\\.\\pipe\\prts-frame-' + framePipe, () => {
      if (done) return server.close();
      if (!isCurrent()) return cancel();
      try {
        proc.stdin.write(JSON.stringify({ framePipe, generation, preview, manual }) + '\n', err => {
          if (err) cancel();
        });
      } catch { cancel(); }
    });
  });
  return { promise, cancel: () => cancel() };
}
module.exports = { captureLibrary, requestWindowFrame };
