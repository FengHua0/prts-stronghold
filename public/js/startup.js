// 首绘前执行；Android WebView 只允许同源脚本。
(() => {
  const params = new URLSearchParams(location.search);
  const root = document.documentElement;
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
