import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { DropResult, FleetEvent } from './fleet';
import { PRESET_LIST, PRESETS, heightAt, type PresetId } from './scenarios';
import { DEFAULT_FLEET_SETTINGS, createFleetScene, type FleetLayer, type FleetScene, type FleetSettings, type FleetSpeed, type FleetStatus, type FleetView } from './scene';
import './sandbox.css';

const LAYERS: ReadonlyArray<{ id: FleetLayer; label: string }> = [{ id: 'trails', label: 'Trails' }, { id: 'routes', label: 'Routes' }, { id: 'trees', label: 'Trees' }, { id: 'labels', label: 'IDs' }];
const VIEWS: ReadonlyArray<{ id: FleetView; label: string }> = [{ id: 'orbit', label: 'Orbit' }, { id: 'top', label: 'Top' }, { id: 'follow', label: 'Follow' }];
const SPEEDS: readonly FleetSpeed[] = [0.5, 1, 2, 4];
const PHASE_CODE: Record<string, string> = { pad: 'PAD', launch: 'LCH', transit: 'TRN', active: 'ACT', hold: 'DRP', rtb: 'RTB', land: 'LND', service: 'SVC' };
const EVENT_TONE: Partial<Record<FleetEvent['type'], string>> = { DROPOUT: 'bad', DROP_REJECT: 'bad', RTB: 'bad', LANDED: 'bad', RSV_ASSIGN: 'warn', RSV_LAUNCH: 'warn', SLOT_FILLED: 'good', FLEET_FORMED: 'good', RESERVE_READY: 'info', SIM_START: 'info' };
const clock = (t: number) => { const s = Math.max(0, t); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${(s % 60).toFixed(1).padStart(4, '0')}`; };
const fixed = (v: number) => v.toFixed(1);

type SuccessfulDrop = Extract<DropResult, { ok: true }>;
type Handover =
  | { phase: 'preview'; dropped: string; dropAt: number; guided: true }
  | { phase: 'vacant' | 'launching' | 'filled'; result: SuccessfulDrop; afterSeq: number; guided: boolean };

const MILESTONES = ['Slot vacant', 'Reserve launching', 'Slot filled'];
const MILESTONE_INDEX = { preview: -1, vacant: 0, launching: 1, filled: 2 };

function HandoverStrip({ handover }: { handover: Handover }) {
  const step = MILESTONE_INDEX[handover.phase];
  const detail = handover.phase === 'preview'
    ? `20/20 active · ${handover.dropped} selected`
    : `${handover.result.dropped} → ${handover.result.reserve} · ${handover.result.slot}`;
  return <div className="fleet-handover" role="region" aria-label="Handover milestones">
    <p role="status">{detail}<span className="fleet-sr-only">{step >= 0 ? `. ${MILESTONES[step]}` : ''}</span></p>
    <ol>{MILESTONES.map((label, index) => <li key={label} aria-current={index === step ? 'step' : undefined} data-done={index < step}>{label}</li>)}</ol>
  </div>;
}

/** UI adapter over the scene facade; all values shown come from scene/sim status. */
export function Sandbox() {
  const hostRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<FleetScene | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const [status, setStatus] = useState<FleetStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState(0);
  const [settings, setSettings] = useState<FleetSettings>(DEFAULT_FLEET_SETTINGS);
  const [showWaypoints, setShowWaypoints] = useState(true);
  const [lastDrop, setLastDrop] = useState<DropResult | null>(null);
  const [handover, setHandover] = useState<Handover | null>(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let disposed = false;
    let scene: FleetScene | null = null;
    setError(null);
    try {
      scene = createFleetScene(host, {
        initial: settingsRef.current,
        onUpdate: next => { if (!disposed) setStatus(next); },
        onError: message => { if (!disposed) { setError(message); setHandover(null); } },
      });
      sceneRef.current = scene;
      if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) scene.play();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'WebGL unavailable.'); }
    return () => { disposed = true; scene?.dispose(); if (sceneRef.current === scene) sceneRef.current = null; };
  }, [retryKey]);

  const events = status?.events ?? [];
  const visibleEvents = showWaypoints ? events : events.filter(event => event.type !== 'WAYPOINT');
  useLayoutEffect(() => { const log = logRef.current; if (log && stickRef.current) log.scrollTop = log.scrollHeight; }, [visibleEvents.at(-1)?.seq, showWaypoints]);

  const scene = () => sceneRef.current;
  const update = (patch: Partial<FleetSettings>) => setSettings(current => ({ ...current, ...patch }));
  const choosePreset = (preset: PresetId) => { update({ preset }); setLastDrop(null); setHandover(null); scene()?.setPreset(preset); };
  const chooseSpeed = (speed: FleetSpeed) => { update({ speed }); scene()?.setSpeed(speed); };
  const chooseView = (view: FleetView) => { update({ view }); scene()?.setView(view); };
  const toggleLayer = (layer: FleetLayer) => { const on = !settings.layers[layer]; update({ layers: { ...settings.layers, [layer]: on } }); scene()?.setLayer(layer, on); };
  const dropout = () => {
    if (guiding) return;
    const renderer = scene();
    const result = renderer?.dropout();
    if (!result) return;
    setLastDrop(result);
    if (result.ok) {
      renderer?.select(result.dropped);
      setHandover({ phase: 'vacant', result, afterSeq: status?.totalEvents ?? 0, guided: false });
    }
  };
  const reset = () => { setLastDrop(null); setHandover(null); scene()?.reset(); };
  const guiding = Boolean(handover?.guided && handover.phase !== 'filled');
  const startDemo = () => {
    const renderer = scene();
    if (!renderer) return;
    const view = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'orbit' : 'follow';
    renderer.pause();
    const prepared = renderer.prepareDemo(view);
    renderer.setSpeed(1);
    update({ view, speed: 1 });
    setLastDrop(null);
    setHandover({ phase: 'preview', dropped: prepared.dropped, dropAt: prepared.t + 1.5, guided: true });
    renderer.play();
  };
  const stopDemo = () => { scene()?.pause(); setHandover(null); };

  useEffect(() => {
    const renderer = sceneRef.current;
    if (!renderer || !status || !handover || handover.phase === 'filled') return;
    if (handover.phase === 'preview') {
      if (status.t < handover.dropAt) return;
      const result = renderer.dropout();
      setLastDrop(result);
      setHandover(result.ok ? { phase: 'vacant', result, afterSeq: status.totalEvents, guided: true } : null);
      return;
    }
    const { result, afterSeq, guided } = handover;
    const reserveEvents = status.events.filter(event => event.seq > afterSeq && event.id === result.reserve && event.detail === result.slot);
    if (reserveEvents.some(event => event.type === 'SLOT_FILLED')) {
      setHandover({ ...handover, phase: 'filled' });
      if (guided) renderer.pause();
    } else if (handover.phase === 'vacant' && reserveEvents.some(event => event.type === 'RSV_LAUNCH')) {
      renderer.select(result.reserve);
      setHandover({ ...handover, phase: 'launching' });
    }
  }, [status, handover]);

  const select = (id: string) => scene()?.select(status?.selected === id ? null : id);
  const disabled = Boolean(error) || !status;
  const playing = status?.playing ?? false;
  const selected = status?.drones.find(drone => drone.id === status.selected) ?? null;
  const counts = status?.counts;
  const preset = PRESETS[status?.preset ?? settings.preset];

  return <section className="fleet" aria-labelledby="fleet-title">
    <header className="fleet-bar">
      <div className="fleet-title"><h1 id="fleet-title">Fleet</h1><span className="fleet-sim" title="Authored simulation">SIM</span></div>
      <dl className="fleet-kpis" aria-label="Fleet counters">
        <div><dt>T+</dt><dd className="fleet-clock">{status ? clock(status.t) : '—'}</dd></div>
        <div><dt>ACT</dt><dd data-tone="good">{counts ? `${counts.active}/20` : '—'}</dd></div>
        <div><dt>TRN</dt><dd data-tone="warn">{counts?.transit ?? '—'}</dd></div>
        <div><dt>RSV</dt><dd data-tone="info">{counts ? counts.reserve : '—'}</dd></div>
        <div><dt>OUT</dt><dd data-tone="bad">{counts?.out ?? '—'}</dd></div>
        <div><dt>EVT</dt><dd>{status?.totalEvents ?? '—'}</dd></div>
        <div><dt>FPS</dt><dd>{status ? (status.playing ? status.fps || '…' : '—') : '—'}</dd></div>
      </dl>
    </header>

    <div className="fleet-toolbar" role="toolbar" aria-label="Fleet controls">
      <div className="fleet-seg" role="group" aria-label="Terrain preset">{PRESET_LIST.map(item => <button key={item.id} aria-pressed={settings.preset === item.id} onClick={() => choosePreset(item.id)} disabled={disabled}>{item.name}</button>)}</div>
      <div className="fleet-group">
        <button className="fleet-primary" onClick={() => (playing ? scene()?.pause() : scene()?.play())} disabled={disabled}>{playing ? 'Pause' : 'Play'}</button>
        <button className="fleet-quiet" onClick={reset} disabled={disabled}>Reset</button>
      </div>
      <div className="fleet-seg" role="group" aria-label="Playback speed">{SPEEDS.map(value => <button key={value} aria-pressed={settings.speed === value} onClick={() => chooseSpeed(value)} disabled={disabled}>{value}×</button>)}</div>
      <button className="fleet-demo" onClick={guiding ? stopDemo : startDemo} disabled={disabled}>{guiding ? 'Stop demo' : handover?.guided ? 'Replay demo' : 'Run demo'}</button>
      <button className="fleet-drop" onClick={dropout} disabled={disabled || guiding} aria-disabled={status ? !status.drop.ok : undefined} title={status && !status.drop.ok ? status.drop.reason : 'Scripted dropout + reserve replacement'}>Drop + replace</button>
      <div className="fleet-seg" role="group" aria-label="Layers">{LAYERS.map(layer => <button key={layer.id} aria-pressed={settings.layers[layer.id]} onClick={() => toggleLayer(layer.id)} disabled={disabled}>{layer.label}</button>)}</div>
    </div>

    <div className="fleet-main">
      <div className="fleet-stage-stack">
        {handover && <HandoverStrip handover={handover} />}
        <div className="fleet-stage">
        <div ref={hostRef} className="fleet-canvas" role="img" aria-label={`Authored 3D fleet animation, ${preset.name} terrain`} />
        <div className="fleet-rail">
          <div className="fleet-seg vertical" role="group" aria-label="Camera view">{VIEWS.map(item => <button key={item.id} aria-pressed={(status?.view ?? settings.view) === item.id} onClick={() => chooseView(item.id)} disabled={disabled}>{item.label}</button>)}</div>
          <div className="fleet-seg vertical" role="group" aria-label="Zoom"><button aria-label="Zoom in" onClick={() => scene()?.zoom(1)} disabled={disabled}>+</button><button aria-label="Zoom out" onClick={() => scene()?.zoom(-1)} disabled={disabled}>−</button></div>
          <button className="fleet-quiet" aria-label="Recenter view" onClick={() => scene()?.resetView()} disabled={disabled}>⌖</button>
        </div>
        <div className="fleet-chip-row" aria-hidden="true">
          <span>{preset.name.toUpperCase()}</span><span>{status ? `${status.trees} TREES` : ''}</span><span>{status?.speed ?? settings.speed}×</span>
          {status?.replacement && <span data-tone="warn">{`${status.replacement.dropped}→${status.replacement.reserve} ${status.replacement.slot}`}</span>}
        </div>
        {error && <div className="fleet-fallback" role="alert"><strong>3D view unavailable</strong><span>{error}</span><button className="fleet-primary" onClick={() => { setStatus(null); setError(null); setRetryKey(k => k + 1); }}>Retry 3D</button></div>}
        </div>
      </div>

      <aside className="fleet-side">
        <section className="fleet-panel fleet-events" aria-labelledby="fleet-events-title">
          <div className="fleet-panel-head"><h2 id="fleet-events-title">Events</h2><span className="fleet-mono">{events.length}/160</span><button className="fleet-mini" aria-pressed={showWaypoints} onClick={() => setShowWaypoints(v => !v)}>WP</button></div>
          <div ref={logRef} className="fleet-log" role="log" aria-label="Event log" tabIndex={0} onScroll={event => { const el = event.currentTarget; stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }}>
            <table><colgroup><col className="c-time" /><col className="c-seq" /><col className="c-id" /><col /></colgroup>
              <thead><tr><th>T+</th><th>#</th><th>ID</th><th>EVENT / REASON</th></tr></thead>
              <tbody>{visibleEvents.map(event => <tr key={event.seq} data-tone={EVENT_TONE[event.type]}><td>{clock(event.t)}</td><td>{event.seq}</td><td>{event.id}</td><td><b>{event.type}</b><span>{event.reason}{event.detail ? ` · ${event.detail}` : ''}</span></td></tr>)}</tbody>
            </table>
          </div>
          <p className="fleet-drop-status" role="status" aria-live="polite">{lastDrop ? (lastDrop.ok ? `DROP ${lastDrop.dropped} · ${lastDrop.reserve}→${lastDrop.slot}` : `REJECT ${lastDrop.reason}`) : ''}</p>
        </section>

        <section className="fleet-panel" aria-labelledby="fleet-roster-title">
          <div className="fleet-panel-head"><h2 id="fleet-roster-title">Roster</h2><span className="fleet-mono">24</span></div>
          <div className="fleet-roster" role="group" aria-label="Drone roster">{status?.drones.map(drone => <button key={drone.id} data-cat={drone.category} aria-pressed={status.selected === drone.id} aria-label={`${drone.id} ${drone.phase}`} onClick={() => select(drone.id)} disabled={disabled}><b>{drone.id}</b><span>{PHASE_CODE[drone.phase]}</span></button>)}</div>
        </section>

        <section className="fleet-panel fleet-inspector" aria-label="Selected drone">
          {selected ? <>
            <img src="/assets/fleet/drone-reference.webp" alt="Reference render of the modelled quadrotor" width="120" height="80" />
            <dl>
              <div><dt>ID</dt><dd>{selected.id}</dd></div>
              <div><dt>SLOT</dt><dd>{selected.slot ?? 'POOL'}</dd></div>
              <div><dt>PHASE</dt><dd data-cat={selected.category}>{PHASE_CODE[selected.phase]}</dd></div>
              <div><dt>SQD</dt><dd>{selected.squad === null ? '—' : 'ABCD'[selected.squad]}</dd></div>
              <div><dt>XYZ</dt><dd>{selected.position.map(fixed).join(' ')}</dd></div>
              <div><dt>AGL</dt><dd>{fixed(selected.position[1] - heightAt(preset, selected.position[0], selected.position[2]))}</dd></div>
            </dl>
          </> : <span className="fleet-empty">No drone selected</span>}
        </section>
      </aside>
    </div>
  </section>;
}
