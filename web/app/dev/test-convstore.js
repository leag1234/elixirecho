// Conversations stored one per record, previous version kept (convstore.js). Offline, in memory:
//   deno run --config bots/deno.json web/app/dev/test-convstore.js
const { convStore, readConvs } = await import("../src/convstore.js");
let ok = true;
const check = (c, what) => { console.log(`${c ? "ok  " : "FAIL"} ${what}`); ok &&= !!c; };
// A store like store.js: values copied, setMany all-or-nothing, a key can be made unreadable.
function memStore() {
  const m = new Map(), broken = new Set(), unreadable = new Set();
  const copy = (v) => structuredClone(v);
  return {
    m, broken, writes: [],
    async get(k) { if (broken.has(k)) { unreadable.add(k); return undefined; } return m.has(k) ? copy(m.get(k)) : undefined; },
    async set(k, v) { m.set(k, copy(v)); broken.delete(k); },
    async del(k) { m.delete(k); broken.delete(k); },
    async setMany(items, dels = []) { this.writes.push(items.map(([k]) => k)); for (const k of dels) { m.delete(k); broken.delete(k); } for (const [k, v] of items) { m.set(k, copy(v)); broken.delete(k); } },
    async keys() { return [...m.keys()]; },
    get unreadable() { return [...unreadable]; },
  };
}
const conv = (id, n) => ({ id, kind: "direct", messages: Array.from({ length: n }, (_, i) => ({ id: `${id}-${i}`, text: `m${i}` })), state: new Uint8Array([1, 2, n]) });

// 1. Moving from the single record.
{
  const s = memStore();
  await s.set("convs", [conv("a", 2), conv("b", 3)]);
  const cs = convStore(s);
  const { convs } = await cs.load();
  check(convs.length === 2 && convs[1].messages.length === 3, "the old single record is read");
  await cs.save(convs, [["seen", ["x"]]]);
  check(!s.m.has("convs") && s.m.has("conv:a:0") && s.m.has("conv:b:0") && s.m.get("convIndex").list.length === 2, "written one record per conversation, the old record deleted in the same write");
  check(s.writes[0].includes("seen"), "the other values go in the same write");
  const back = await readConvs(s);
  check(back.length === 2 && back[0].state instanceof Uint8Array && back[0].state[2] === 2, "read back the new way, bytes included");
}
// 2. Only changed conversations are written, into the other slot.
{
  const s = memStore();
  const cs = convStore(s);
  await cs.load();
  const a = conv("a", 1), b = conv("b", 1);
  await cs.save([a, b]);
  a.messages.push({ id: "a-new", text: "new" });
  await cs.save([a, b]);
  check(s.writes[1].join(",") === "conv:a:1,convIndex", `a second save writes only what changed (${s.writes[1].join(",")})`);
  check(s.m.get("conv:a:0").c.messages.length === 1 && s.m.get("conv:a:1").c.messages.length === 2, "the previous version stays beside the new one");
  await cs.save([b]);
  check(!s.m.has("conv:a:0") && !s.m.has("conv:a:1"), "a deleted conversation leaves nothing");
}
// 3. A damaged record costs one conversation at most, or only its last change.
{
  const s = memStore();
  const cs = convStore(s);
  await cs.load();
  const a = conv("a", 1), b = conv("b", 1), c = conv("c", 1);
  await cs.save([a, b, c]);
  a.messages.push({ id: "a-2", text: "two" }); await cs.save([a, b, c]); // a in slot 1, previous in slot 0
  s.broken.add("conv:a:1"); // the newer version of a
  s.broken.add("conv:b:0"); s.broken.add("conv:b:1"); // both versions of b
  const cs2 = convStore(s);
  const r = await cs2.load();
  const ids = r.convs.map((x) => x.id).join(",");
  check(ids === "a,c", `the others are read (${ids})`);
  check(r.fellBack.join() === "a" && r.convs[0].messages.length === 1, "a: its previous version, without the last message");
  check(r.lost.join() === "b", "b: counted as lost");
  check(s.unreadable.includes("conv:a:1"), "the damaged record is reported (the notice in the app)");
  await cs2.save(r.convs);
  check(s.writes.at(-1).includes("conv:a:1") && !s.m.has("conv:b:0"), "the next save writes a again over the damaged record and clears b");
  const cs3 = convStore(s);
  const r3 = await cs3.load();
  check(r3.convs.length === 2 && !r3.fellBack.length && !r3.lost.length, "after that, everything reads normally");
}
// 4. The index itself damaged: rebuilt from the records, newest version of each.
{
  const s = memStore();
  const cs = convStore(s);
  await cs.load();
  const a = conv("a", 1), b = conv("b", 1);
  await cs.save([a, b]);
  await new Promise((r) => setTimeout(r, 5));
  a.messages.push({ id: "a-2", text: "two" }); await cs.save([a, b]);
  s.broken.add("convIndex");
  const r = await convStore(s).load();
  check(r.convs.length === 2 && r.convs.find((x) => x.id === "a").messages.length === 2, "without the index, every conversation is found, in its newest version");
}
// 5. Two saves at once: the later one wins.
{
  const s = memStore();
  const cs = convStore(s);
  await cs.load();
  const a = conv("a", 1);
  const p1 = cs.save([a]);
  const a2 = conv("a", 5);
  const p2 = cs.save([a2]);
  await Promise.all([p1, p2]);
  const back = await readConvs(s);
  check(back[0].messages.length === 5, "saves run one after the other, the last one is kept");
}
// 6. A store without setMany (bots).
{
  const s = memStore(); delete s.setMany; s.setMany = undefined;
  const cs = convStore(s);
  await cs.load();
  await cs.save([conv("a", 1)], [["seen", []]]);
  check((await readConvs(s)).length === 1 && s.m.has("seen"), "stores without transactions work too");
}
console.log(ok ? "CONVSTORE OK" : "CONVSTORE FAILED");
Deno.exit(ok ? 0 : 1);
