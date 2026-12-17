import { useEffect, useRef, useState } from 'react';
import type { AppInfo } from '../../shared/api';
import { installSpikeApi, type CheckResult } from './spike';

export function App() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [count, setCount] = useState(0);
  const [picked, setPicked] = useState<string[] | null>(null);
  const [checks, setChecks] = useState<CheckResult[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    const api = installSpikeApi(() => canvasRef.current);
    void window.pt.getInfo().then((value) => {
      if (!cancelled) setInfo(value);
    });
    void api.runChecks().then((value) => {
      if (!cancelled) setChecks(value);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const failed = checks?.filter((c) => !c.ok).length ?? 0;

  return (
    <main>
      <h1>Pipe Takeoff — toolchain spike</h1>
      <div className="row" data-testid="versions">
        {info
          ? `Electron ${info.versions.electron} · Chromium ${info.versions.chrome} · Node ${info.versions.node} · renderer loaded via ${info.rendererMode}`
          : 'starting…'}
      </div>
      <div className="row">
        <button type="button" data-testid="count-button" onClick={() => setCount((c) => c + 1)}>
          Count
        </button>
        <span data-testid="count-text">Clicked {count} times</span>
      </div>
      <div className="row">
        <button
          type="button"
          data-testid="open-button"
          onClick={() => {
            void window.pt.openFileDialog().then(setPicked);
          }}
        >
          Add drawings…
        </button>
        <span data-testid="picked-text">
          {picked === null ? 'No file chosen yet' : picked.length === 0 ? 'Cancelled' : picked.join(' | ')}
        </span>
      </div>
      <div className="row">
        <canvas ref={canvasRef} data-testid="canvas" width={300} height={150} />
      </div>
      <div className="row" data-testid="checks-summary">
        {checks === null ? 'Running self-checks…' : failed === 0 ? `All ${checks.length} self-checks passed` : `${failed} of ${checks.length} self-checks FAILED`}
      </div>
      <ul className="checks" data-testid="checks">
        {checks?.map((c) => (
          <li key={c.name} className={c.ok ? 'ok' : 'bad'} data-check={c.name} data-ok={String(c.ok)}>
            {c.ok ? 'PASS' : 'FAIL'} {c.name}: {c.detail}
          </li>
        ))}
      </ul>
    </main>
  );
}
