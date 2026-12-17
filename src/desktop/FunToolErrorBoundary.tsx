// 青逝痕 Tenkinoko 制作
import { Component, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface Props {
  children: ReactNode;
  onRetry?: () => void;
  fallback?: ReactNode;
}

export class FunToolErrorBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    if (this.props.fallback !== undefined) return this.props.fallback;
    return (
      <section className="d-fun-message" role="alert">
        <AlertTriangle size={16} aria-hidden="true" />
        <span>该工具加载或运行异常，已隔离，不影响其他工具与主程序。</span>
        <button type="button" className="d-button d-small" onClick={() => {
          this.props.onRetry?.();
          this.setState({ failed: false });
        }}>
          <RefreshCw size={13} />重试加载
        </button>
      </section>
    );
  }
}
