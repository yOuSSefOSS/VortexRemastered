/**
 * Everything the Hangar page shows. Add a model by adding an entry here and a .glb in public/models/hangar/.
 *
 * `unlockedBy` is the chapter that should open the model, from the learning journey plan.
 * It is NOT enforced yet: every model is open until the team decides on locking.
 *
 * size, center and halfHeight are in the model's own metres and only frame the camera.
 */
export const HANGAR_AIRPLANES = [
  {
    id: 'trainer',
    name: 'Small trainer',
    what: 'Four seats and one propeller. Many pilots learn in an airplane like this.',
    realName: 'High-wing single-engine piston trainer',
    engine: 'propeller',
    unlockedBy: 1,
    size: 11,
    center: [-1.4, 0.1, 0],
    halfHeight: 2.6,
    spin: 'propeller',
    moves: ['roll_right', 'nose_up', 'turn_nose_right'],
  },
  {
    id: 'airliner',
    name: 'Airliner',
    what: 'Carries about 180 people. It has one big engine under each wing.',
    realName: 'Narrow-body twin-engine airliner, 37.6 m long',
    engine: 'turbofan',
    unlockedBy: 3,
    size: 38,
    center: [-0.6, 0.8, 0],
    halfHeight: 9,
    spin: 'fans',
    moves: ['roll_right', 'nose_up', 'turn_nose_right'],
    study: { to: '/explore?subject=aircraft', label: 'Study it in depth' },
  },
  {
    id: 'f16',
    name: 'F-16 fighter',
    what: 'One seat, one engine, and built to turn very quickly.',
    realName: 'F-16C Block 50, single-engine fighter',
    engine: 'afterburner',
    unlockedBy: 0,
    builtIn: 'f16',
    study: { to: '/explore?subject=f16', label: 'Study its 12 parts' },
  },
  {
    id: 'supersonic',
    name: 'Supersonic jet',
    what: 'Carries people faster than sound. Its thin triangle wing suits that speed.',
    realName: 'Delta-wing supersonic transport, 61.6 m long',
    engine: 'afterburner',
    unlockedBy: 7,
    size: 60,
    center: [9, 0.6, 0],
    halfHeight: 11,
    moves: ['roll_right', 'nose_up', 'turn_nose_right'],
  },
];

export const HANGAR_ENGINES = [
  {
    id: 'propeller',
    name: 'Propeller engine',
    what: 'Small fires push four pistons. The pistons turn the propeller, and the propeller pulls the airplane forward.',
    realName: 'Horizontally opposed four-cylinder, four-stroke piston engine',
    unlockedBy: 5,
    size: 1.5,
    center: [0.1, 0, 0],
    halfHeight: 0.82,
    apartZoom: 1.1,
    // One cylinder does all four steps in turn, so each step plays one quarter of the `run` clip.
    cylinder: { x: 0.165, head: 0.262, crown: 0.034, radius: 0.063, view: 0.93 },
    stepWindow: { bang: 0, blow: 0.25, suck: 0.5, squeeze: 0.75 },
    steps: {
      suck: 'The piston slides back and pulls air and fuel into the cylinder.',
      squeeze: 'The piston comes forward and squeezes the air and fuel into a tiny space.',
      bang: 'A spark lights the fuel. The burst pushes the piston back hard, and that turns the propeller.',
      blow: 'The piston comes forward again and pushes the used smoke out.',
    },
  },
  {
    id: 'turbofan',
    name: 'Big fan engine',
    what: 'A huge fan at the front pushes most of the air. The fire in the middle keeps the fan turning.',
    realName: 'Two-spool high-bypass turbofan',
    study: { to: '/explore?subject=engine', label: 'Study it in depth' },
    unlockedBy: 5,
    size: 4.7,
    center: [-1.6, 0, 0],
    halfHeight: 1.4,
    apartZoom: 1.65,
    apartShift: [0, -0.6, 0],
    steps: {
      suck: 'The big fan pulls air in. Most of it flows around the middle of the engine and gives most of the push.',
      squeeze: 'Rows of blue fans pack the rest of the air into a smaller and smaller space.',
      bang: 'Fuel sprays into the squeezed air and burns without stopping. The air gets very hot and wants to spread out.',
      blow: 'The hot air rushes out of the back. On its way it spins the red wheels, and they turn the fans at the front.',
    },
    streams: [
      { hot: true, count: 90, path: [[0.9, 0.5], [-0.15, 0.48], [-0.55, 0.47], [-1.05, 0.36], [-1.8, 0.325], [-2.05, 0.32], [-2.3, 0.34], [-2.6, 0.37], [-3.15, 0.44], [-3.7, 0.42], [-5.0, 0.36]], fire: 0.5 },
      { hot: false, count: 90, path: [[0.9, 0.86], [-0.2, 0.82], [-0.6, 0.82], [-1.95, 0.84], [-3.2, 0.84], [-5.0, 0.8]] },
    ],
  },
  {
    id: 'afterburner',
    name: 'Afterburner engine',
    what: 'A thin engine for very fast jets. It can burn extra fuel at the back for a strong push.',
    realName: 'Low-bypass afterburning turbofan',
    unlockedBy: 5,
    size: 6,
    center: [-2.3, 0, 0],
    halfHeight: 1.0,
    apartZoom: 1.3,
    apartShift: [0, -0.5, 0],
    extraFire: 'Extra fuel burns behind the engine. The push gets much stronger, but the fuel runs out fast, so pilots use it for a short time.',
    steps: {
      suck: 'Three rows of fans at the front pull air in.',
      squeeze: 'Rows of blue fans pack the air into a smaller and smaller space.',
      bang: 'Fuel sprays into the squeezed air and burns without stopping. The rings further back can burn even more.',
      blow: 'The hot air spins the red wheels, then shoots out of the back. The petals at the end open and close to aim the push.',
    },
    streams: [
      { hot: true, count: 120, path: [[0.8, 0.35], [-0.1, 0.37], [-0.6, 0.36], [-1.1, 0.32], [-1.5, 0.305], [-1.95, 0.325], [-2.3, 0.36], [-3.0, 0.34], [-4.3, 0.36], [-4.9, 0.3], [-6.4, 0.28]], fire: 0.36 },
    ],
  },
];

export const HANGAR_MODELS = [...HANGAR_AIRPLANES, ...HANGAR_ENGINES];
export const DEFAULT_HANGAR_MODEL = 'airliner';

export const ENGINE_STEPS = [
  { id: 'suck', label: 'Suck' },
  { id: 'squeeze', label: 'Squeeze' },
  { id: 'bang', label: 'Bang' },
  { id: 'blow', label: 'Blow' },
];

export const AIRPLANE_MOVES = {
  roll_right: {
    label: 'Tip right',
    say: 'The gold panel on the right wing goes up and the left one goes down, so the airplane tips to the right.',
    tilt: { x: 0.5 },
  },
  nose_up: {
    label: 'Climb',
    say: 'The gold panels tilt up. They push the tail down, so the nose rises.',
    tilt: { z: 0.28 },
  },
  turn_nose_right: {
    label: 'Turn nose',
    say: 'The gold panel on the tail fin swings right, so the nose swings right too.',
    tilt: { y: -0.5 },
  },
};

/** One plain sentence for a tapped part: by engine part name, or by airplane zone. */
export const PART_NOTES = {
  cover: 'Guides the air smoothly into the fan.',
  guide_vanes: 'Straighten the air after the fan has spun it.',
  casing: 'Holds the hot, squeezed air inside.',
  first_squeeze: 'Start squeezing the air.',
  main_squeeze: 'Squeeze the air much harder.',
  still_blades: 'Do not turn. They straighten the air between the spinning rows.',
  burner: 'Fuel burns here.',
  first_turbine: 'Hot air spins it, and it turns the main squeezing fans.',
  last_turbine: 'Hot air spins it, and it turns the front fan.',
  inner_shaft: 'Joins the last turbine to the front fan.',
  outer_shaft: 'Joins the first turbine to the main squeezing fans.',
  pipes: 'Bring fuel to the fire.',
  flame_holder: 'Burns extra fuel for a stronger push.',
  flame: 'This is where the extra fuel burns.',
  crankcase: 'Holds the turning parts together.',
  cylinders: 'Each one is a tube where fuel burns.',
  spark_plugs: 'Each one makes the spark that lights the fuel.',
  exhaust_pipes: 'Carry the used smoke away.',
  crankshaft: 'Turns the back and forth of the pistons into spinning.',
  pistons: 'The burst of fire pushes it.',
  rods: 'Joins the piston to the crankshaft.',
  fire: 'The burning fuel pushes the piston.',
  propeller: 'Pushes air back, and that pulls the airplane forward.',
  fuselage: 'Part of the body. It holds the people and the bags.',
  wings: 'Part of the wing. The wings hold the airplane up.',
  tail: 'Part of the tail. The tail keeps the airplane steady.',
  engines: 'Part of the engine. The engine pushes the airplane forward.',
  gear: 'Part of the wheels. The airplane stands and lands on them.',
  cockpit: 'The pilots sit here.',
};

export const getHangarModel = (id) => HANGAR_MODELS.find((m) => m.id === id) || null;
export const isEngine = (model) => HANGAR_ENGINES.includes(model);
export const airplanesWithEngine = (engineId) => HANGAR_AIRPLANES.filter((a) => a.engine === engineId);
export const modelFile = (id) => `/models/hangar/${id}.glb`;
