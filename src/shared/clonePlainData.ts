// 赛季表和阵容是可序列化的普通数据。旧 WebView 仅在这里走 JSON 副本，
// 不给全局挂一个无法处理 Blob、Map 等对象的 structuredClone 替身。
export function clonePlainData<T extends object>(value: T): T {
  return typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));
}
