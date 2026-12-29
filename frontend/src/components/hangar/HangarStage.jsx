import React, { Suspense, useEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Environment, Lightformer, OrbitControls, useGLTF } from '@react-three/drei';
import * as THREE from 'three';
import { AIRPLANE_MOVES, isEngine, modelFile } from '../../data/hangarModels';

const FOV = 30;
const UNIT = 8; // every model is scaled to about this many units across
const GOLD = new THREE.Color('#FFB400');
const COLD = new THREE.Color('#4FB3FF');
const HOT = new THREE.Color('#FF6A1A');
const GAS = { suck: '#6FC2FF', squeeze: '#2E8BFF', bang: '#FF7A1A', blow: '#8C96A8' };

const smooth = (from, to, dt, rate) => from + (to - from) * (1 - Math.exp(-dt * rate));

/** Nearest parent (or self) that carries the value written into the .glb. */
function partOf(object, key) {
  for (let o = object; o; o = o.parent) if (o.userData?.[key]) return o;
  return null;
}

/* ---- Look of the parts. Every change is undone by swapping the original material back. ---- */
function setLook(scene, look) {
  scene.traverse((o) => {
    if (!o.isMesh) return;
    if (o.userData.plain) {
      if (o.material !== o.userData.plain) o.material.dispose();
      o.material = o.userData.plain;
      delete o.userData.plain;
    }
    const kind = look?.(o);
    if (!kind) return;
    o.userData.plain = o.material;
    o.material = o.material.clone();
    if (kind === 'gold') {
      o.material.color.lerp(GOLD, 0.9);
      o.material.emissive.copy(GOLD);
      o.material.emissiveIntensity = 0.4;
    } else {
      o.material.transparent = true;
      o.material.opacity = 0.09;
      o.material.depthWrite = false;
    }
  });
}

function buildRig(gltf, model) {
  const mixer = new THREE.AnimationMixer(gltf.scene);
  const clips = {};
  gltf.animations.forEach((clip) => {
    const action = mixer.clipAction(clip);
    action.play();
    const always = clip.name === 'run' || clip.name === model.spin;
    // `apart` and `afterburner` own their parts, so they hold frame 0 when off. Panel clips share parts, so only one has weight.
    const holds = clip.name === 'apart' || clip.name === 'afterburner';
    action.weight = always || holds ? 1 : 0;
    action.paused = !always || !!model.cylinder;
    clips[clip.name] = {
      action,
      always,
      holds,
      now: 0,
      length: clip.duration,
      nodes: new Set(clip.tracks.map((t) => t.name.split('.')[0])),
    };
  });
  return { mixer, clips };
}

function moveRig(rig, { model, step, apart, extraFire, move, calm }, dt, clock) {
  const goals = { apart, afterburner: extraFire, [move]: true };
  Object.entries(rig.clips).forEach(([name, clip]) => {
    if (clip.always) {
      if (model.cylinder) {
        // Four-stroke engine: play the whole cycle, or repeat one quarter of it with a short pause.
        const quarter = Math.min(1, (clock.step / 1.7) % 1.35);
        const at = step ? model.stepWindow[step] + quarter * 0.2499 : (clock.run / 6.5) % 1;
        clip.action.time = (calm && !step ? 0 : at) * clip.length;
      } else {
        clip.action.timeScale = calm ? 0 : name === 'run' ? 0.7 : 1;
      }
      return;
    }
    const goal = goals[name] ? 1 : 0;
    const most = calm ? 1 : dt / (clip.holds ? 1.4 : 0.7);
    clip.now += Math.max(-most, Math.min(most, goal - clip.now));
    if (!clip.holds) clip.action.weight = clip.now > 0 ? 1 : 0;
    clip.action.time = clip.now * clip.length * 0.9999;
  });
  rig.mixer.update(dt);
}

function Model({ model, step, apart, extraFire, move, calm, onTap, onReady }) {
  const gltf = useGLTF(modelFile(model.id));
  const tilt = useRef();
  const gas = useRef();
  const rig = useRef(null);
  const clock = useRef({ run: 0, step: 0 });
  const scale = UNIT / model.size;

  useEffect(() => {
    rig.current = buildRig(gltf, model);
    onReady(model.id);
    return () => {
      rig.current.mixer.stopAllAction();
      rig.current.mixer.uncacheRoot(gltf.scene);
      rig.current = null;
    };
  }, [gltf, model, onReady]);

  useEffect(() => {
    clock.current.step = 0;
    const panels = move && rig.current?.clips[move]?.nodes;
    if (panels) {
      setLook(gltf.scene, (mesh) => {
        for (let o = mesh; o; o = o.parent) if (panels.has(o.name)) return 'gold';
        return null;
      });
    } else if (step && !model.cylinder) {
      setLook(gltf.scene, (mesh) => (partOf(mesh, 'step')?.userData.step === step ? null : 'faded'));
    }
    return () => setLook(gltf.scene, null);
  }, [gltf, model, move, step]);

  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.05);
    if (!rig.current) return;
    clock.current.run += dt;
    clock.current.step += dt;
    moveRig(rig.current, { model, step, apart, extraFire, move, calm }, dt, clock.current);

    const lean = AIRPLANE_MOVES[move]?.tilt || {};
    ['x', 'y', 'z'].forEach((axis) => {
      tilt.current.rotation[axis] = calm
        ? lean[axis] || 0
        : smooth(tilt.current.rotation[axis], lean[axis] || 0, dt, 1.8);
    });

    if (gas.current) {
      const piston = gltf.scene.getObjectByName('piston_1');
      const top = piston.position.z + model.cylinder.crown;
      const room = Math.max(0.004, model.cylinder.head - top);
      gas.current.position.z = top + room / 2;
      gas.current.scale.y = room;
    }
  });

  return (
    <group scale={scale}>
      <group ref={tilt}>
        <group position={model.center.map((c) => -c)}>
          <primitive
            object={gltf.scene}
            onClick={(e) => {
              if (e.delta > 6) return;
              e.stopPropagation();
              const part = partOf(e.object, 'label');
              if (part) onTap({ label: part.userData.label, zone: part.userData.zone });
            }}
          />
          {model.cylinder && step && (
            <mesh ref={gas} position={[model.cylinder.x, 0, 0]} rotation={[Math.PI / 2, 0, 0]}>
              <cylinderGeometry args={[model.cylinder.radius, model.cylinder.radius, 1, 32]} />
              <meshBasicMaterial color={GAS[step]} transparent opacity={0.55} depthWrite={false} />
            </mesh>
          )}
          {model.streams && !apart && !calm && model.streams.map((s) => <AirStream key={s.path[0][1]} stream={s} />)}
        </group>
      </group>
    </group>
  );
}

/** Dots that ride the air through a jet engine: blue going in, orange after the fire. */
function AirStream({ stream }) {
  const mesh = useRef();
  const { points, dots } = useMemo(() => {
    const curve = new THREE.CatmullRomCurve3(stream.path.map(([x, r]) => new THREE.Vector3(x, r, 0)));
    // A fixed spread instead of random numbers keeps renders repeatable.
    const spread = (i, k) => (i * k) % 1;
    return {
      points: curve.getPoints(160),
      dots: Array.from({ length: stream.count }, (_, i) => ({
        at: spread(i, 0.618034),
        angle: spread(i, 0.754878) * Math.PI * 2,
        off: (spread(i, 0.569841) - 0.5) * 0.09,
      })),
    };
  }, [stream]);
  const work = useMemo(() => ({ m: new THREE.Matrix4(), c: new THREE.Color() }), []);

  useFrame(({ clock }) => {
    if (!mesh.current) return;
    dots.forEach((dot, i) => {
      const u = (dot.at + clock.elapsedTime * 0.16) % 1;
      const p = points[Math.floor(u * 160)];
      const r = p.y + dot.off;
      work.m.makeTranslation(p.x, r * Math.cos(dot.angle), r * Math.sin(dot.angle));
      mesh.current.setMatrixAt(i, work.m);
      const heat = stream.hot ? THREE.MathUtils.smoothstep(u, stream.fire - 0.04, stream.fire + 0.08) : 0;
      mesh.current.setColorAt(i, work.c.copy(COLD).lerp(HOT, heat));
    });
    mesh.current.instanceMatrix.needsUpdate = true;
    if (mesh.current.instanceColor) mesh.current.instanceColor.needsUpdate = true;
  });

  return (
    <instancedMesh ref={mesh} args={[undefined, undefined, stream.count]} frustumCulled={false} raycast={() => null}>
      <sphereGeometry args={[0.017, 8, 6]} />
      <meshBasicMaterial toneMapped={false} />
    </instancedMesh>
  );
}

/** Frames the model for any screen shape and glides to a better view when a button needs one. */
function CameraRig({ model, step, apart, move, calm }) {
  const get = useThree((s) => s.get);
  const size = useThree((s) => s.size);
  const hasControls = useThree((s) => !!s.controls);
  const glide = useRef(null);
  const shown = useRef(null);

  useEffect(() => {
    if (!hasControls) return undefined;
    const { camera, controls } = get();
    const scale = UNIT / model.size;
    const half = Math.tan((FOV * Math.PI) / 360);
    // Far enough back to fit the width and the height. `room` leaves extra height, for example for a tilting airplane.
    const fit = (across, up, room = 1.25) =>
      Math.max((across * 0.54 * scale) / (half * (size.width / size.height)), (up * scale * room) / half);
    let distance = fit(model.size, model.halfHeight);
    const target = new THREE.Vector3();
    let from = new THREE.Vector3(1, 0.42, 0.95);
    if (isEngine(model)) from = new THREE.Vector3(0.42, 0.42, 1);
    if (move) {
      from = new THREE.Vector3(-1, 0.45, 0.55);
      distance = Math.max(distance * 1.35, fit(model.size, model.halfHeight, 2.9));
    } else if (apart) {
      distance *= model.apartZoom;
      if (model.apartShift) target.fromArray(model.apartShift).multiplyScalar(scale);
    } else if (step && model.cylinder) {
      target.set(model.cylinder.x - model.center[0], 0, 0.15).multiplyScalar(scale);
      from = new THREE.Vector3(0.2, 1, 0.75);
      distance = fit(model.cylinder.view, model.cylinder.view * 0.35);
    }
    const position = from.setLength(distance).add(target);
    controls.minDistance = distance * 0.35;
    controls.maxDistance = distance * 2.2;

    const jump = calm || shown.current !== model.id;
    shown.current = model.id;
    if (jump) {
      camera.position.copy(position);
      controls.target.copy(target);
      controls.update();
      glide.current = null;
    } else {
      glide.current = { position, target };
    }
    const stop = () => {
      glide.current = null;
    };
    controls.addEventListener('start', stop);
    return () => controls.removeEventListener('start', stop);
  }, [apart, calm, get, hasControls, model, move, size.height, size.width, step]);

  useFrame(({ camera, controls }, delta) => {
    if (!glide.current) return;
    const k = 1 - Math.exp(-Math.min(delta, 0.05) * 3.4);
    camera.position.lerp(glide.current.position, k);
    controls.target.lerp(glide.current.target, k);
    if (camera.position.distanceTo(glide.current.position) < 0.02) glide.current = null;
  });
  return null;
}

export default function HangarStage(props) {
  return (
    <Canvas dpr={[1, 1.75]} camera={{ fov: FOV, near: 0.1, far: 200, position: [10, 4, 10] }} gl={{ antialias: true }}>
      <ambientLight intensity={0.35} />
      <directionalLight position={[6, 12, 8]} intensity={2.1} color="#FFF3DC" />
      <Environment resolution={128} frames={1}>
        <color attach="background" args={['#8FB4E0']} />
        <Lightformer intensity={3.2} position={[0, 8, 2]} rotation-x={Math.PI / 2} scale={[14, 8, 1]} />
        <Lightformer intensity={1.4} position={[-8, 1, 4]} rotation-y={Math.PI / 2} scale={[8, 4, 1]} />
        <Lightformer intensity={1.1} position={[8, 1, 4]} rotation-y={-Math.PI / 2} scale={[8, 4, 1]} color="#CFE4FF" />
        <Lightformer intensity={0.5} position={[0, -8, 0]} rotation-x={-Math.PI / 2} scale={[14, 14, 1]} color="#5E6F8C" />
      </Environment>
      <OrbitControls makeDefault enableDamping enablePan={false} />
      <CameraRig {...props} />
      <Suspense fallback={null}>
        <Model key={props.model.id} {...props} />
      </Suspense>
    </Canvas>
  );
}
