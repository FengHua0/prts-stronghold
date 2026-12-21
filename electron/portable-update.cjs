'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const recordPath = dir => path.join(dir, 'hot-update', 'pending-old-exe-cleanup.json');
const releaseVersion = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;

function isProductExe(file, product, version) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || path.normalize(file) !== file
    || typeof version !== 'string' || !releaseVersion.test(version)) return false;
  const code = product.codename.replace(/[^A-Za-z0-9_-]/g, '-');
  return [
    `${code}${product.mode === 'full' ? '-Full' : ''}-${version}-Win64.exe`,
    `${code}-v${version}-Win64.exe`,
    product.desktop.artifactName.replace('${version}', version).replace('${ext}', 'exe'),
  ].includes(path.basename(file));
}

// 只处理原始便携包，不跟随重解析点、硬链接或被替换的同名文件。
function identity(file) {
  const stat = fs.lstatSync(file, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n || fs.realpathSync.native(file) !== file) return null;
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}`;
}

async function prepareCleanup({ product, userDataDir, nativeVersion, targetPath, targetVersion }) {
  const oldPath = process.env.PORTABLE_EXECUTABLE_FILE;
  if (!oldPath || !isProductExe(oldPath, product, nativeVersion) || !isProductExe(targetPath, product, targetVersion)
    || path.dirname(oldPath) !== path.dirname(targetPath) || oldPath === targetPath) return;
  const file = recordPath(userDataDir);
  try {
    const oldId = identity(oldPath);
    if (!oldId || !identity(targetPath)) return;
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(file, JSON.stringify({
      oldPath, oldId, oldPid: process.pid, oldVersion: nativeVersion, targetPath, targetVersion, createdAt: Date.now(),
    }), { flag: 'wx', mode: 0o600 });
    return file;
  } catch {
    // 目录只读或已有交接时仍允许启动已校验的新版。
  }
}

async function cleanupOldPortable({ product, userDataDir, nativeVersion, shell }) {
  const current = process.env.PORTABLE_EXECUTABLE_FILE;
  if (!current) return;
  const file = recordPath(userDataDir);
  let raw;
  try {
    raw = await fs.promises.readFile(file, 'utf8');
    const { oldPath, oldId, oldPid, oldVersion, targetPath, targetVersion, createdAt } = JSON.parse(raw);
    const age = Date.now() - createdAt;
    if (current !== targetPath || nativeVersion !== targetVersion || !Number.isSafeInteger(createdAt)
      || age < 0 || age > 10 * 60_000 || !Number.isSafeInteger(oldPid) || oldPid <= 0 || oldPid === process.pid
      || !isProductExe(current, product, nativeVersion) || !isProductExe(oldPath, product, oldVersion)
      || path.dirname(oldPath) !== path.dirname(current) || oldPath === current || !oldId) return;
    if (oldVersion.localeCompare(nativeVersion, 'en', { numeric: true }) >= 0) return;
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        process.kill(oldPid, 0);
      } catch (error) {
        if (error.code !== 'ESRCH') return;
        const currentId = identity(current);
        if (!currentId || currentId === oldId || identity(oldPath) !== oldId) return;
        if (typeof shell.trashItem === 'function') await shell.trashItem(oldPath);
        else await fs.promises.unlink(oldPath);
        return;
      }
      await delay(250);
    }
  } catch {
    // 缺少交接、文件变化或回收站失败时保留旧包，不影响启动。
  } finally {
    if (raw !== undefined) await fs.promises.unlink(file).catch(() => {});
  }
}

module.exports = { prepareCleanup, cleanupOldPortable };
