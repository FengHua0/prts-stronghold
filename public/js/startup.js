// 首绘前执行；Android WebView 只允许同源脚本。
(() => {
  // 目录和干员索引在首个模块求值时就会用到这两个方法，必须早于 import。
  if (!Object.hasOwn) {
    Object.defineProperty(Object, 'hasOwn', {
      configurable: true, writable: true,
      value: (object, key) => Object.prototype.hasOwnProperty.call(object, key),
    });
  }
  if (!Array.prototype.at) {
    Object.defineProperty(Array.prototype, 'at', {
      configurable: true, writable: true,
      value: function at(index) {
        'use strict';
        const n = Math.trunc(+index || 0);
        const i = n < 0 ? this.length + n : n;
        return i >= 0 && i < this.length ? this[i] : undefined;
      },
    });
  }
  const params = new URLSearchParams(location.search);
  const root = document.documentElement;
  // 老内核若连入口模块也无法解析，启动页仍可给出操作指引。正常挂载会移除该页。
  if (params.get('mobile') === '1' && !String.prototype.replaceAll) {
    document.addEventListener('DOMContentLoaded', () => {
      const card = document.querySelector('#app-startup .prts-s-card');
      if (card) card.textContent = '若无法进入，请在系统应用商店更新 Android 系统 WebView 或 Chrome，再重新打开应用。';
    }, { once: true });
  }
  if (params.get('no-splash') === '1') root.dataset.noSplash = '1';
  if (params.get('embedded') === '1' && params.get('overlay') !== '1' && window.PRTSLanHost) {
    root.dataset.embedded = '1';
  }
  if (params.get('game-overlay') === '1' || params.get('hud') === '1') {
    root.classList.add('prts-hud-transparent');
    if (params.get('game-overlay') === '1') root.classList.add('prts-game-overlay');
    root.style.background = 'transparent';
  }
})();
