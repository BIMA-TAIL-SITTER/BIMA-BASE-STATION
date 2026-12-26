import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";

const jsx = (type, props) => ({ type, props });

function text(node) {
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(text).join("");
  return node?.props ? text(node.props.children) : "";
}

function findSaveButton(node) {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findSaveButton(child);
      if (found) return found;
    }
    return null;
  }
  if (node.type === "button" && text(node).includes("SAVE & RECONNECT")) return node;
  return findSaveButton(node.props?.children);
}

test("mission endpoints are saved sequentially and the modal waits for both responses", async () => {
  const requests = [];
  let releaseFirst;
  const closed = [];
  let confirmations = 0;
  const settings = {
    1: { streamPort: "", tcpIp: "", mavlinkPort: "", jsonPort: "", missionUdpPort: "", raspiIp: "" },
    2: { streamPort: "", tcpIp: "", mavlinkPort: "", jsonPort: "", missionUdpPort: "", raspiIp: "" },
    3: { streamPort: "", tcpIp: "", mavlinkPort: "", jsonPort: "", missionUdpPort: "15560", raspiIp: "100.95.70.29" },
    4: { streamPort: "", tcpIp: "", mavlinkPort: "", jsonPort: "", missionUdpPort: "15561", raspiIp: "100.95.70.29" },
  };
  const agents = {
    1: { hasVideo: true },
    2: { hasVideo: true },
    3: { hasVideo: false },
    4: { hasVideo: false },
  };
  const imports = {
    react: {
      useCallback: (callback) => callback,
      useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
    },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "@/config/agents": {
      createDefaultConnectionRecord: () => structuredClone(settings),
      UAV_AGENT_BY_ID: agents,
      UAV_IDS: [1, 2, 3, 4],
    },
    "@/hooks/useGCSStore": {
      useGCSStore: () => ({
        isEditModalOpen: true,
        uavs: {},
        setUAVConfig() {},
        setIsEditModalOpen: (open) => closed.push(open),
      }),
    },
    "@/lib/jsonListener": { setJsonListener: async () => null },
    "./UAVConnectionCardGrid": { __esModule: true, default: () => null },
  };
  const output = ts.transpileModule(
    readFileSync(new URL("../src/components/modal/EditConnectionModal.tsx", import.meta.url), "utf8"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } },
  ).outputText;
  const context = vm.createContext({
    exports: {},
    window: {
      location: { origin: "http://localhost:3000" },
      confirm: () => { confirmations += 1; return true; },
    },
    console,
    require: (name) => {
      assert.ok(name in imports, `Unexpected import ${name}`);
      return imports[name];
    },
    fetch: (url, options) => {
      requests.push({ url, body: JSON.parse(options.body) });
      if (requests.length === 1) {
        return new Promise((resolve) => {
          releaseFirst = () => resolve({
            ok: true,
            json: async () => ({
              success: true,
              relink: {
                success: false,
                requires_ground_confirmation: true,
                detail: "recovery requires grounded confirmation",
              },
            }),
          });
        });
      }
      return Promise.resolve({ ok: true, json: async () => ({ success: true, relink: { success: true } }) });
    },
  });
  vm.runInContext(output, context);

  const component = context.exports.default();
  const tree = component.type(component.props);
  const saving = findSaveButton(tree).props.onClick();

  assert.deepEqual(requests.map(({ body }) => body.slot), [3]);
  releaseFirst();
  await saving;

  assert.deepEqual(requests.map(({ body }) => body.slot), [3, 3, 4]);
  assert.deepEqual(requests.map(({ body }) => body.mission_udp_port), [15560, 15560, 15561]);
  assert.deepEqual(requests.map(({ body }) => body.confirm_grounded), [false, true, true]);
  assert.equal(confirmations, 1);
  assert.deepEqual(closed, [false]);
});
