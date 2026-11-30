import { lazy, Suspense, useMemo, useRef } from 'react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { WorkspaceCommandContext, type WorkspaceLibrary } from './components/CommandPalette';

const AppShell = lazy(() => import('./AppShell'));

interface AppProps {
  initError?: string | null;
}

export default function App({ initError = null }: AppProps) {
  const toggleAssistant = useRef<(() => void) | null>(null);
  const openLibrary = useRef<((library: WorkspaceLibrary) => void) | null>(null);
  const revealCurrentEntry = useRef<(() => void) | null>(null);
  const commands = useMemo(() => ({ toggleAssistant, openLibrary, revealCurrentEntry }), []);

  return (
    <ErrorBoundary>
      <Suspense fallback={null}>
        <WorkspaceCommandContext.Provider value={commands}>
          <AppShell initError={initError} />
        </WorkspaceCommandContext.Provider>
      </Suspense>
    </ErrorBoundary>
  );
}
