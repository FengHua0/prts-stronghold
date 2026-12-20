// 青逝痕 Tenkinoko 制作
type UpdateSource = {
  electronAPI?: { hotUpdate?: { getState(): Promise<unknown> } };
  PRTSUpdate?: { getState(): string };
};

const version = (value: unknown) =>
  typeof value === 'string' && /^\d+\.\d+\.\d+(?:-p\d+)?$/.test(value) ? value : '';

// Only read the running UI. Available/staged releases and the rest of the update state stay local.
export async function readFeedbackVersion(source: UpdateSource): Promise<Record<string, string>> {
  const desktop = source.electronAPI?.hotUpdate;
  const mobile = source.PRTSUpdate;
  if (!desktop?.getState && !mobile?.getState) return {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const state = desktop?.getState
      ? await Promise.race([desktop.getState(), new Promise<null>(resolve => {
          timer = setTimeout(() => resolve(null), 600);
        })])
      : JSON.parse(mobile!.getState());
    if (!state || typeof state !== 'object') return {};
    const meta: Record<string, string> = { runtime: desktop?.getState ? 'Windows' : 'Android' };
    const nativeVersion = version(state.nativeVersion);
    const uiVersion = version(state.uiVersion);
    if (nativeVersion) meta.nativeVersion = nativeVersion;
    if (uiVersion) meta.uiVersion = uiVersion;
    if (['builtin', 'stable', 'pending'].includes(state.activeKind)) meta.activeKind = state.activeKind;
    if (typeof state.builtinBuildId === 'string' && /^[a-f0-9]{16}$/i.test(state.builtinBuildId)) {
      meta.builtinBuildId = state.builtinBuildId;
    }
    return meta;
  } catch {
    return {};
  } finally {
    clearTimeout(timer);
  }
}

export function formatFeedbackVersion(meta?: Record<string, string>): string {
  if (!meta) return '';
  const native = version(meta.nativeVersion);
  const ui = version(meta.uiVersion);
  const fields = [meta.runtime, native && 'v' + native];
  if (meta.activeKind === 'builtin') fields.push('内置界面');
  else if (ui) fields.push((meta.activeKind === 'pending' ? '试运行 ' : '界面 ') + ui);
  if (meta.builtinBuildId) fields.push('构建 ' + meta.builtinBuildId.slice(0, 8));
  return fields.filter(Boolean).join(' · ');
}
