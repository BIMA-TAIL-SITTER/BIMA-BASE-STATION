import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";

const jsx = (type, props) => ({ type, props });

function hooks() {
  const states = [];
  const refs = [];
  let cursor = 0;
  let refCursor = 0;
  return {
    reset() { cursor = 0; refCursor = 0; },
    react: {
      createContext: () => ({ Provider: "Provider" }), useContext() {},
      useState(initial) {
        const i = cursor++;
        if (!(i in states)) states[i] = typeof initial === "function" ? initial() : initial;
        return [states[i], (value) => { states[i] = typeof value === "function" ? value(states[i]) : value; }];
      },
      useRef(value) { const i = refCursor++; return refs[i] ??= { current: value }; },
      useEffect() {}, useCallback: (callback) => callback,
    },
  };
}

function load(file, modules, globals = {}) {
  const output = ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const context = vm.createContext({ exports: {}, process: { env: {} }, ...globals, require: (name) => {
    assert.ok(name in modules, `Unexpected import ${name}`);
    return modules[name];
  } });
  vm.runInContext(output, context);
  return context.exports;
}

function nodes(tree, type) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap((child) => nodes(child, type));
  return [...(tree.type === type ? [tree] : []), ...nodes(tree.props?.children, type)];
}
const label = (node) => Array.isArray(node.props.children) ? node.props.children.join("") : node.props.children;
const button = (tree, text) => nodes(tree, "button").find((node) => label(node) === text);

const CONFIG = { altitudeM: 80, altitudeStepM: 15, laneSpacingM: 60, sweepAngleDeg: null, marginM: 0, leadInM: 40,
  turnRadiusM: 40, speedMs: null, takeoff: false, takeoffAltM: 40, takeoffPitchDeg: 15, endAction: "RTL", loiterRadiusM: 60 };
const GRID = { area_m2: 140000, sweep_angle_deg: 0, warnings: [], routes: [1, 2].map((slot) => ({
  slot, altitude_m: 80, path: [[-7, 110], [-7, 110.004]], lane_count: 3, distance_m: 1500, estimated_time_s: null,
  mission_items: [{ seq: 0, command: 16, frame: 0, lat: -7, lon: 110, alt: 0 }] })) };

function mountContext() {
  const state = hooks();
  const calls = { fetch: [], upload: [], mode: [] };
  const env = { config: { ...CONFIG }, uploadResult: () => ({ success: true, message: "ok" }) };
  const exports = load("../src/components/swarm/FixedWingSwarmContext.tsx", {
    react: state.react, "react/jsx-runtime": { jsx, jsxs: jsx },
    "@/lib/controlApi": {
      uploadMission: async (slot, body) => { calls.upload.push([slot, body]); return env.uploadResult(slot); },
      setMode: async (slot, body) => { calls.mode.push([slot, body.mode]); return { accepted: true, message: "" }; },
    },
    "@/lib/swarmConfig": { useFixedWingConfig: () => env.config },
  }, {
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} }, queueMicrotask,
    fetch: async (url, options) => { calls.fetch.push({ url, body: JSON.parse(options.body) }); return { ok: true, json: async () => GRID }; },
  });
  return { calls, env, render() { state.reset(); return exports.FixedWingSwarmProvider({ children: null }).props.value; } };
}

test("grid request carries the drawn area, participants, config and live start positions", async () => {
  const app = mountContext();
  let fw = app.render();
  assert.equal(await fw.generate({}), false, "fewer than 3 vertices is rejected locally");
  for (const point of [[-7, 110], [-7, 110.004], [-7.003, 110.004]]) fw.addVertex(point);
  fw = app.render();
  assert.equal(await fw.generate({ 1: [-7.004, 110.002] }), true);
  const [{ url, body }] = app.calls.fetch;
  assert.ok(url.endsWith("/api/swarm/fw/grid"));
  assert.deepEqual(body.vertices, [[-7, 110], [-7, 110.004], [-7.003, 110.004]]);
  assert.deepEqual(body.slots, [1, 2]);
  assert.equal(body.lane_spacing_m, 60);
  assert.deepEqual(body.starts, { 1: [-7.004, 110.002] });
  assert.equal(app.render().stale, false);
});

test("a changed config marks the grid stale and blocks upload; failures are reported per UAV", async () => {
  const app = mountContext();
  let fw = app.render();
  for (const point of [[-7, 110], [-7, 110.004], [-7.003, 110.004]]) fw.addVertex(point);
  await app.render().generate({});
  app.env.config = { ...CONFIG, laneSpacingM: 80 };
  fw = app.render();
  assert.equal(fw.stale, true);
  assert.equal(await fw.upload(), false);
  assert.equal(app.calls.upload.length, 0);

  app.env.config = CONFIG;
  app.env.uploadResult = (slot) => slot === 2 ? { success: false, message: "MAV_MISSION_DENIED" } : { success: true, message: "ok" };
  assert.equal(await app.render().upload(), false);
  fw = app.render();
  assert.deepEqual(app.calls.upload.map(([slot]) => slot), [1, 2]);
  assert.equal(fw.status[1].upload, "ACCEPTED");
  assert.equal(fw.status[2].upload, "FAILED");
  assert.match(fw.error, /UAV 02: MAV_MISSION_DENIED/);
});

function mountPanel(fw) {
  const state = hooks();
  const exports = load("../src/components/swarm/FixedWingSwarmPanel.tsx", {
    react: state.react, "react/jsx-runtime": { jsx, jsxs: jsx }, "next/link": { default: "a" },
    "@/config/agents": { FIXED_WING_IDS: [1, 2], UAV_AGENT_BY_ID: { 1: { shortLabel: "UAV 01", color: "blue" }, 2: { shortLabel: "UAV 02", color: "amber" } } },
    "@/lib/swarmConfig": { updateFixedWingConfig() {}, useFixedWingConfig: () => CONFIG },
    "./FixedWingSwarmContext": { useFixedWingSwarm: () => fw },
    "./NumberField": { NumberField: "NumberField" },
    "@/hooks/useFwCompanionStatus": {
      useFwCompanionStatus: () => ({ 1: { port: 5001, listening: true, age_s: 0.4 }, 2: { port: 5002, listening: true, age_s: 9 } }),
      companionState: (link) => !link ? "UNKNOWN" : link.age_s <= 3 ? "CONNECTED" : "DISCONNECTED",
    },
  });
  const props = { telemetry: { 1: { armed: true, flight_mode: "LOITER" }, 2: { armed: true, flight_mode: "LOITER" } },
    mavlinkStatuses: { 1: "ARMED", 2: "ARMED" } };
  return { render() { state.reset(); return exports.FixedWingSwarmPanel(props); } };
}

test("AUTO needs an accepted upload on every participant and an explicit confirmation", () => {
  const commands = [];
  const fw = { vertices: [[-7, 110], [-7, 110.004], [-7.003, 110.004]], drawing: false, slots: [1, 2], grid: GRID,
    stale: false, status: { 1: { upload: "ACCEPTED" } }, busy: false, error: "",
    setDrawing() {}, toggleSlot() {}, removeVertex() {}, clearArea() {}, generate() {}, upload() {},
    command: (mode) => commands.push(mode) };
  const app = mountPanel(fw);
  assert.equal(button(app.render(), "Mulai AUTO").props.disabled, true);
  fw.status = { 1: { upload: "ACCEPTED" }, 2: { upload: "ACCEPTED" } };
  let tree = app.render();
  assert.equal(button(tree, "Mulai AUTO").props.disabled, false);
  button(tree, "Mulai AUTO").props.onClick();
  assert.deepEqual(commands, []);
  tree = app.render();
  button(tree, "Konfirmasi Mulai AUTO").props.onClick();
  assert.deepEqual(commands, ["AUTO"]);
  fw.stale = true;
  tree = app.render();
  assert.equal(button(tree, "Mulai AUTO").props.disabled, true);
  assert.equal(button(tree, "Upload grid").props.disabled, true);
});

test("each fixed-wing card shows its companion link next to the name, separate from MAVLink", () => {
  const fw = { vertices: [], drawing: false, slots: [1, 2], grid: null, stale: false, status: {}, busy: false, error: "",
    setDrawing() {}, toggleSlot() {}, removeVertex() {}, clearArea() {}, generate() {}, upload() {}, command() {} };
  const heads = nodes(mountPanel(fw).render(), "span").filter((node) => node.props.className === "fw-participant-head");
  const chip = (head) => nodes(head, "span").find((node) => node.props.className?.includes("swarm-chip"));
  assert.equal(chip(heads[0]).props.children, "Terhubung");
  assert.equal(chip(heads[1]).props.children, "Terputus");
  assert.match(chip(heads[1]).props.title, /9 s/);
});
