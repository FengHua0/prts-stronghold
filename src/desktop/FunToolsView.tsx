// 青逝痕 Tenkinoko 制作
import { memo, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { FunToolErrorBoundary } from './FunToolErrorBoundary';
import { detectFunToolEnvironment, FUN_TOOLS, resolveFunTools, type FunToolDefinition } from './funToolsRegistry';
import type { TacticalRadioController } from './tacticalRadio';

interface Props {
  visible: boolean;
  radio: TacticalRadioController;
  registry?: readonly FunToolDefinition[];
}

interface PanelProps {
  tool: ReturnType<typeof resolveFunTools>[number];
  active: boolean;
  radio: TacticalRadioController;
}

function ToolContent({ tool, active, radio }: PanelProps) {
  const [failure, setFailure] = useState<Error | null>(null);
  // 事件、异步任务和资源 onError 可主动将失败交给自己的边界。
  const reportError = useCallback((error: unknown) => {
    setFailure(error instanceof Error ? error : new Error('工具运行异常'));
  }, []);
  if (failure) throw failure;
  const Entry = tool.entry;
  return <Entry active={active} radio={radio} reportError={reportError} />;
}

function ToolPanel(props: PanelProps) {
  const { tool, active } = props;
  const [visited, setVisited] = useState(active);
  useEffect(() => {
    if (active && tool.keepAliveInBackground) setVisited(true);
  }, [active, tool.keepAliveInBackground]);
  if (!active && !(visited && tool.keepAliveInBackground)) return null;
  return (
    <div className="d-ref-body d-fun-scroll" role="tabpanel" aria-label={tool.name} hidden={!active}>
      {tool.unavailableReason ? (
        <div className="d-fun-message" role="status">{tool.unavailableReason}</div>
      ) : (
        <FunToolErrorBoundary onRetry={tool.entry.retryLoad}>
          <Suspense fallback={<div className="d-muted" role="status">正在加载{tool.name}…</div>}>
            <ToolContent {...props} />
          </Suspense>
        </FunToolErrorBoundary>
      )}
    </div>
  );
}

export const FunToolsView = memo(function FunToolsView({ visible, radio, registry = FUN_TOOLS }: Props) {
  const [env] = useState(detectFunToolEnvironment);
  const [nativeVersion, setNativeVersion] = useState<string | null>();
  const [selected, setSelected] = useState<string>();
  const tools = useMemo(() => resolveFunTools(registry, { ...env, nativeVersion }), [registry, env, nativeVersion]);
  const activeId = tools.find(tool => tool.id === selected)?.id ?? tools[0]?.id;
  const needsVersion = tools.some(tool => tool.minShellVersion !== undefined);

  useEffect(() => {
    if (!needsVersion) return;
    let mounted = true;
    const readVersion = async () => {
      const state = window.PRTSUpdate
        ? JSON.parse(window.PRTSUpdate.getState())
        : await window.electronAPI?.hotUpdate?.getState?.();
      return state?.nativeVersion ?? null;
    };
    void readVersion().catch(() => null).then(version => {
      if (mounted) setNativeVersion(version);
    });
    return () => { mounted = false; };
  }, [needsVersion]);

  return (
    <div className="d-ref-shell d-fun-shell" hidden={!visible}>
      <div className="d-ref-subnav">
        <div className="d-fun-tabs" role="tablist" aria-label="趣味工具列表">
          {tools.map(({ id, icon: Icon, name, description }) => (
            <button key={id} type="button" role="tab" title={`${name}\n${description}`}
              aria-selected={activeId === id} onClick={() => setSelected(id)}>
              <FunToolErrorBoundary fallback={null}><Icon size={14} /></FunToolErrorBoundary>
              <span>{name}</span>
            </button>
          ))}
        </div>
      </div>
      {!tools.length && <div className="d-fun-message" role="status">当前平台暂无可用工具。</div>}
      {tools.map(tool => (
        tool.minShellVersion !== undefined && nativeVersion === undefined
          ? visible && activeId === tool.id && <div key={tool.id} className="d-fun-message" role="status">正在检查客户端版本…</div>
          : <ToolPanel key={tool.id} tool={tool} active={visible && activeId === tool.id} radio={radio} />
      ))}
    </div>
  );
});
