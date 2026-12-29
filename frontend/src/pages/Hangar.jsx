import React, { Component, useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useGLTF } from '@react-three/drei';
import HangarStage from '../components/hangar/HangarStage';
import F16FalconAssembly, { F16_PARTS } from '../components/three/F16FalconAssembly';
import { useApp } from '../context/AppContext';
import {
  AIRPLANE_MOVES,
  DEFAULT_HANGAR_MODEL,
  ENGINE_STEPS,
  HANGAR_AIRPLANES,
  HANGAR_ENGINES,
  PART_NOTES,
  airplanesWithEngine,
  getHangarModel,
  isEngine,
  modelFile,
} from '../data/hangarModels';
import './Hangar.css';

const HINT = 'Drag to turn it. Tap a part to see its name.';
const ENGINE_HINT = 'Press 1, 2, 3, then 4 to see how it works.';
const NOTHING = { step: null, move: null, apart: false, extraFire: false, tapped: null };

const wantsCalm = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/** A model that fails to load must not take the whole page down. */
class StageGuard extends Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <p className="hg-loading" role="alert">
        This model did not load. Check your connection, then open the page again.
      </p>
    );
  }
}

function sentence(model, state) {
  if (state.tapped) return state.tapped;
  if (state.move) return AIRPLANE_MOVES[state.move].say;
  if (state.step) return model.steps[state.step];
  if (state.extraFire) return model.extraFire || 'Extra fuel burns at the back for a much stronger push.';
  if (state.apart) return 'Tap a part to see its name and what it does.';
  return isEngine(model) ? ENGINE_HINT : HINT;
}

function Picker({ title, models, current }) {
  return (
    <div className="hg-group">
      <h2>{title}</h2>
      <ul>
        {models.map((m) => (
          <li key={m.id}>
            <Link
              to={`/hangar/${m.id}`}
              aria-current={m.id === current ? 'true' : undefined}
              onPointerEnter={() => !m.builtIn && useGLTF.preload(modelFile(m.id))}
            >
              <img src={`/models/hangar/thumbs/${m.id}.webp`} alt="" width="96" height="60" />
              <span>{m.name}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

function HangarModel({ model }) {
  const { audienceTrack } = useApp();
  const navigate = useNavigate();
  const { state: cameFrom } = useLocation();
  const [state, setState] = useState(NOTHING);
  const [ready, setReady] = useState(false);
  const [calm] = useState(wantsCalm);
  const engine = isEngine(model);

  const onReady = useCallback(() => setReady(true), []);
  const onTap = useCallback(({ label, zone }) => {
    const note = PART_NOTES[zone] || '';
    setState((s) => ({ ...s, tapped: `${label}. ${note}` }));
  }, []);
  const onTapF16 = (id) => {
    const part = F16_PARTS.find((p) => p.id === id);
    setState((s) => ({ ...s, tapped: part ? `${part.shortLabel}. ${part.kidExplanation}` : null }));
  };
  // Only one button is active at a time. Tapping a part keeps it, so parts can be named in any step or while apart.
  const press = (key, value) =>
    setState((s) => ({ ...NOTHING, [key]: s[key] === value ? NOTHING[key] : value }));

  // A panel move shows for a few seconds, then the airplane levels out. A part name tapped meanwhile stays.
  useEffect(() => {
    if (!state.move) return undefined;
    const t = setTimeout(() => setState((s) => ({ ...s, move: null })), 7000);
    return () => clearTimeout(t);
  }, [state.move]);

  const pairs = engine ? airplanesWithEngine(model.id) : [getHangarModel(model.engine)];
  const pair = pairs.find((p) => p.id === cameFrom?.from) || pairs[0];

  return (
    <>
      <section className="hg-stage" aria-label={model.name}>
        <header>
          <h1>{model.name}</h1>
          <p>{model.what}</p>
          {audienceTrack === 'engineering' && <p className="hg-real">{model.realName}</p>}
        </header>
        <div className="hg-canvas">
          <StageGuard>
            {model.builtIn === 'f16' ? (
              <F16FalconAssembly
                explodeFactor={state.apart ? 1 : 0}
                flightMode={state.extraFire}
                selectedPartId={null}
                onSelectPart={onTapF16}
                showLabels={false}
              />
            ) : (
              <>
                <HangarStage model={model} calm={calm} onTap={onTap} onReady={onReady} {...state} />
                {!ready && <p className="hg-loading">Bringing it out...</p>}
              </>
            )}
          </StageGuard>
        </div>
      </section>

      <section className="hg-panel" aria-label="Try it">
        <p className="hg-say" aria-live="polite">
          {sentence(model, state)}
        </p>
        <div className="hg-actions">
          {engine && (
            <div className="hg-steps" role="group" aria-label="How it works, in four steps">
              {ENGINE_STEPS.map((s, i) => (
                <button key={s.id} type="button" aria-pressed={state.step === s.id} onClick={() => press('step', s.id)}>
                  <b>{i + 1}</b> {s.label}
                </button>
              ))}
            </div>
          )}
          {model.moves?.map((m) => (
            <button key={m} type="button" aria-pressed={state.move === m} onClick={() => press('move', m)}>
              {AIRPLANE_MOVES[m].label}
            </button>
          ))}
          {(engine || model.builtIn) && (
            <button type="button" aria-pressed={state.apart} onClick={() => press('apart', true)}>
              {state.apart ? 'Put back' : 'Take apart'}
            </button>
          )}
          {(model.extraFire || model.builtIn) && (
            <button type="button" aria-pressed={state.extraFire} onClick={() => press('extraFire', true)}>
              Extra fire
            </button>
          )}
          <button
            type="button"
            className="hg-pair"
            onClick={() => navigate(`/hangar/${pair.id}`, { state: { from: model.id } })}
          >
            {engine ? 'See its airplane' : 'See its engine'}
          </button>
        </div>
        {model.study && (
          <Link className="hg-study" to={model.study.to}>
            {model.study.label}
          </Link>
        )}
      </section>
    </>
  );
}

export default function Hangar() {
  const { modelId = DEFAULT_HANGAR_MODEL } = useParams();
  const model = getHangarModel(modelId);
  const picker = useRef(null);

  // On phones the picker scrolls sideways, so keep the open model in sight.
  useEffect(() => {
    const box = picker.current;
    const item = box?.querySelector('[aria-current]');
    if (item) box.scrollLeft = item.offsetLeft - (box.clientWidth - item.offsetWidth) / 2;
  }, [modelId]);

  if (!model) return <Navigate to="/hangar" replace />;
  return (
    <div className="hg">
      <nav className="hg-picker" aria-label="Choose a model" ref={picker}>
        <Picker title="Airplanes" models={HANGAR_AIRPLANES} current={model.id} />
        <Picker title="Engines" models={HANGAR_ENGINES} current={model.id} />
      </nav>
      <HangarModel key={model.id} model={model} />
    </div>
  );
}
