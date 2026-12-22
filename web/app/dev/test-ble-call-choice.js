globalThis.window = globalThis;
const { Calls, callPath } = await import("../src/call.js");

function assert(ok, what) { if (!ok) throw new Error(what); }
function fakeClient(kind = "direct") {
  const client = {
    convs: [{ id: "c1", kind, label: "Peer" }],
    pool: { relays: [{ state: "open", url: "mesh://local" }] },
    tor: false,
    sent: [],
    sendCall(convId, m) { this.sent.push([convId, m]); return Promise.resolve(true); },
  };
  return client;
}

globalThis.EchoMesh = { enabled: () => true };
globalThis.EchoBleCall = { start: () => true, link() {}, mute() {}, stop() {} };

const online = fakeClient();
online.pool.relays.push({ state: "open", url: "wss://example.test" });
assert(callPath(online, online.convs[0]) === "webrtc", "online stays on WebRTC");

const client = fakeClient();
const calls = new Calls(client, { onChange: () => {}, onLine: () => {} });
const lines = [];
calls.onLine = (convId, key) => lines.push([convId, key]);
calls.onChange = () => {};
await calls.start("c1", false);
assert(calls.call?.via === "ble", "offline 1:1 uses BLE");
assert(calls.call.video === false, "BLE call has no video");
const offer = client.sent.find(([, m]) => m.k === "offer")?.[1];
assert(offer?.via === "ble", "offer carries via ble");
assert(offer?.key?.length === 64, "offer carries a 32-byte key");
assert(offer?.token?.length === 16, "offer carries an 8-byte token");
calls.end("hangup");

globalThis.EchoMesh.enabled = () => false;
assert(callPath(client, client.convs[0]) === "needNetwork", "offline without mesh needs a network");
await calls.start("c1", false);
assert(lines.at(-1)?.[1] === "call.needNetwork", "needNetwork is shown at once");
assert(!calls.call, "no call is created without mesh");

const group = fakeClient("group");
assert(callPath(group, group.convs[0]) === "offlineGroup", "offline group is refused");
const groupCalls = new Calls(group, { onChange: () => {}, onLine: () => {} });
groupCalls.onLine = (convId, key) => lines.push([convId, key]);
groupCalls.onChange = () => {};
await groupCalls.start("c1", false);
assert(lines.at(-1)?.[1] === "call.offlineGroup", "offlineGroup is shown at once");
assert(!groupCalls.call, "no group call is created offline");

const unsupported = fakeClient();
const unsupportedCalls = new Calls(unsupported, { onChange: () => {}, onLine: () => {} });
const unsupportedLines = [];
unsupportedCalls.onLine = (convId, key) => unsupportedLines.push([convId, key]);
unsupportedCalls.onChange = () => {};
unsupportedCalls.onSignal(unsupported.convs[0], "peer", { k: "offer", cid: "cid", via: "ble", key: "0".repeat(64), token: "0".repeat(16), video: false }, false);
assert(unsupportedLines.at(-1)?.[1] === "call.bleUnsupported", "unsupported callee sees a missed call");
assert(!unsupportedCalls.call, "unsupported callee does not ring");
assert(unsupported.sent.at(-1)?.[1]?.r === "bleUnsupported", "unsupported callee answers with bleUnsupported");

// Only one phone has no network: the online caller's WebRTC offer reaches it over Bluetooth. It does not
// ring; it asks for Bluetooth, and the caller calls again over Bluetooth by itself.
globalThis.EchoMesh.enabled = () => true;
const offlineCallee = fakeClient();
const offlineCalls = new Calls(offlineCallee, { onChange: () => {}, onLine: () => {} });
offlineCalls.onLine = () => {}; offlineCalls.onChange = () => {};
await offlineCalls.onSignal(offlineCallee.convs[0], "peer", { k: "offer", cid: "0123456789abcdef", sdp: "v=0", video: false, ts: Date.now() }, false);
assert(!offlineCalls.call, "an offline callee does not ring for a WebRTC call");
assert(offlineCallee.sent.at(-1)?.[1]?.r === "tryBle", "it asks the caller for Bluetooth");

const onlineCaller = fakeClient();
onlineCaller.pool.relays.push({ state: "open", url: "wss://example.test" });
const callerCalls = new Calls(onlineCaller, { onChange: () => {}, onLine: () => {} });
callerCalls.onLine = () => {}; callerCalls.onChange = () => {};
callerCalls.call = { cid: "0123456789abcdef", convId: "c1", dir: "out", video: false, status: "ringing", peerName: "Peer", started: Date.now() };
await callerCalls.onSignal(onlineCaller.convs[0], "peer", { k: "end", cid: "0123456789abcdef", r: "tryBle", ts: Date.now() }, false);
assert(callerCalls.call?.via === "ble" && callerCalls.call.dir === "out", "the caller calls again over Bluetooth");
assert(onlineCaller.sent.some(([, m]) => m.k === "offer" && m.via === "ble"), "with a Bluetooth offer");
callerCalls.end("hangup");

// What the callee's app keeps of a Bluetooth offer and answer (every message goes through cleanPayload).
const { cleanPayload } = await import("../src/proto.js");
const now = Date.now();
const bleOffer = cleanPayload({ id: "abcd", ts: now, t: "call", k: "offer", cid: "0123456789abcdef", via: "ble", key: "a".repeat(64), token: "b".repeat(16), video: false }, now);
assert(bleOffer?.via === "ble" && bleOffer.key === "a".repeat(64) && bleOffer.token === "b".repeat(16), "a Bluetooth offer keeps its key and token");
assert(cleanPayload({ id: "abce", ts: now, t: "call", k: "offer", cid: "0123456789abcdef", via: "ble", key: "xyz", token: "b".repeat(16) }, now) === null, "a Bluetooth offer with a bad key is dropped");
const bleAnswer = cleanPayload({ id: "abcf", ts: now, t: "call", k: "answer", cid: "0123456789abcdef", via: "ble" }, now);
assert(bleAnswer?.via === "ble" && bleAnswer.k === "answer", "a Bluetooth answer is kept");
assert(cleanPayload({ id: "abd0", ts: now, t: "call", k: "offer", cid: "0123456789abcdef" }, now) === null, "a WebRTC offer without sdp is still dropped");

console.log("BLE CALL CHOICE OK");
Deno.exit(0);
