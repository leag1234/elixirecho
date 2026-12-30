// Conversations on this device: one record per conversation, so that a damaged record costs one
// conversation, not all of them (#8: one record held them all, and a sudden restart lost it).
//
// Each conversation has two slots, "conv:<id>:0" and "conv:<id>:1". A changed conversation is written
// into the slot it is not in, so the previous version stays beside it; if the newer one cannot be read
// back, the previous one is used (the last messages may be missing: they come back from the relays).
// "convIndex" lists the conversations and their current slot; it is written in the same transaction
// as the slots (store.setMany), so it never names a slot that was not written. Unchanged conversations
// are not written again.
//
// Before: everything in "convs". Read once, then written the new way, and "convs" deleted in the same
// transaction. A moved account (transfer.js) still arrives as "convs".
const INDEX = "convIndex";
const LEGACY = "convs";
const slotKey = (id, slot) => `conv:${id}:${slot}`;
const SLOT_KEY = /^conv:(.+):([01])$/;

const b64 = (u8) => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
const te = new TextEncoder();
async function fingerprint(v) {
  const text = JSON.stringify(v, (k, x) => (x instanceof Uint8Array ? { __u8: b64(x) } : x));
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", te.encode(text)));
  return b64(d.subarray(0, 16));
}
const readable = async (store, k) => { try { return await store.get(k); } catch (e) { if (e?.key === "error.locked") throw e; console.warn(`[convs] ${k}:`, e?.message || e); return undefined; } };
const unwrap = (rec) => (rec && typeof rec === "object" && rec.c && typeof rec.c === "object" ? rec : null);

export function convStore(store) {
  const where = new Map(); // id -> { slot, fp }: what is on the device now
  let legacy = false; // "convs" still there: deleted with the first save
  let unreadableIds = []; // both slots damaged: deleted with the first save
  let chain = Promise.resolve(); // saves one after the other: two at once could leave an older one last

  // -> { convs, fellBack: [ids read from their previous version], lost: [ids that could not be read] }
  async function load() {
    const old = await readable(store, LEGACY);
    if (Array.isArray(old)) { legacy = true; return { convs: old, fellBack: [], lost: [] }; }
    let index = await readable(store, INDEX);
    if (!Array.isArray(index?.list)) index = await rebuildIndex();
    const convs = [], fellBack = [], lost = [];
    for (const { id, slot } of index.list) {
      let rec = unwrap(await readable(store, slotKey(id, slot)));
      let at = slot;
      if (!rec) { at = 1 - slot; rec = unwrap(await readable(store, slotKey(id, at))); if (rec) fellBack.push(id); }
      if (!rec) { lost.push(id); continue; }
      // From the previous version: written again at the next save (into the damaged slot).
      where.set(id, { slot: at, fp: at === slot ? await fingerprint(rec.c) : null });
      convs.push(rec.c);
    }
    unreadableIds = lost;
    if (fellBack.length || lost.length) console.warn(`[convs] previous version used: ${fellBack.length}, lost: ${lost.length}`);
    return { convs, fellBack, lost };
  }

  // The index itself could not be read: the slots found on the device, the newer of each pair.
  async function rebuildIndex() {
    const ids = new Set();
    for (const k of (await store.keys?.()) || []) { const m = typeof k === "string" && k.match(SLOT_KEY); if (m) ids.add(m[1]); }
    const list = [];
    for (const id of ids) {
      const a = unwrap(await readable(store, slotKey(id, 0))), b = unwrap(await readable(store, slotKey(id, 1)));
      if (a || b) list.push({ id, slot: !a ? 1 : !b ? 0 : (b.at > a.at ? 1 : 0) });
    }
    if (list.length) console.warn(`[convs] index rebuilt from ${list.length} conversation(s)`);
    return { list };
  }

  // convs: what to keep (already serialized for storage); extra: other [key, value] written in the same transaction.
  function save(convs, extra = []) {
    const run = async () => {
      const items = [], dels = [], next = new Map(), list = [];
      const now = Date.now();
      for (let i = 0; i < convs.length; i++) {
        const c = convs[i];
        const id = typeof c?.id === "string" && c.id && !c.id.includes(":") ? c.id : `noid${i}`;
        if (next.has(id)) continue;
        const fp = await fingerprint(c);
        const was = where.get(id);
        if (was && was.fp === fp) { next.set(id, was); list.push({ id, slot: was.slot }); continue; }
        const slot = was ? 1 - was.slot : 0;
        items.push([slotKey(id, slot), { at: now, c }]);
        next.set(id, { slot, fp });
        list.push({ id, slot });
      }
      for (const id of where.keys()) if (!next.has(id)) dels.push(slotKey(id, 0), slotKey(id, 1)); // deleted conversations
      for (const id of unreadableIds) if (!next.has(id)) dels.push(slotKey(id, 0), slotKey(id, 1));
      if (legacy) dels.push(LEGACY);
      items.push([INDEX, { v: 1, list }], ...extra);
      if (store.setMany) await store.setMany(items, dels);
      else { // stores without transactions (bots, tests): slots first, then the index
        for (const [k, v] of items) await store.set(k, v);
        for (const k of dels) await store.del(k);
      }
      where.clear();
      for (const [id, w] of next) where.set(id, w);
      legacy = false;
      unreadableIds = [];
    };
    const p = chain.then(run, run);
    chain = p.catch(() => {});
    return p;
  }

  return { load, save };
}

// The conversations as one list (a moved account, see transfer.js), whichever way they are stored.
export async function readConvs(store) { return (await convStore(store).load()).convs; }
