import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { watchTheme } from './lib/themeBridge';
import './index.css';

declare global {
  interface Window {
    __orbitBoot?: { mounted: boolean; record(message: string): void };
  }
}

const boxStyle: React.CSSProperties = {
  padding: '16px',
  fontFamily: 'var(--vscode-font-family, monospace)',
  fontSize: '12px',
  lineHeight: 1.6,
  whiteSpace: 'pre-wrap',
  color: 'var(--vscode-errorForeground, #f14c4c)',
};

/**
 * Without this, a throw during render unmounts the tree and the panel goes
 * blank with the reason only in a devtools console nobody has open.
 */
class StartupBoundary extends React.Component<
  { children: React.ReactNode },
  { message: string | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { message: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { message: `${error.message}\n\n${error.stack ?? ''}`.slice(0, 4000) };
  }

  componentDidCatch(error: Error) {
    window.__orbitBoot?.record(error.message);
  }

  render() {
    if (this.state.message) {
      return <div style={boxStyle}>{`Orbit UI crashed while rendering.\n\n${this.state.message}`}</div>;
    }
    return this.props.children;
  }
}

function MountedSignal() {
  React.useEffect(() => {
    if (window.__orbitBoot) window.__orbitBoot.mounted = true;
  }, []);
  return null;
}

watchTheme(document);

const container = document.getElementById('root');
if (container) {
  ReactDOM.createRoot(container).render(
    <StartupBoundary>
      <MountedSignal />
      <App />
    </StartupBoundary>,
  );
}
