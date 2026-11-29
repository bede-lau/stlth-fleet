import { lazy, Suspense } from 'react';
import { Brand } from './ui/Brand';

const Sandbox = lazy(() => import('./sandbox/Sandbox').then(module => ({ default: module.Sandbox })));

export default function App() {
  return <>
    <header className="shell-header"><a href="/" aria-label="STLTH" className="brand"><Brand /></a></header>
    <main className="page page-sandbox">
      <Suspense fallback={<p className="sandbox-loading" role="status">Loading fleet…</p>}><Sandbox /></Suspense>
    </main>
  </>;
}
