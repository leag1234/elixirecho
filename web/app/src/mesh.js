import { Relay, verifyEvent } from "./nostr.js";

export function matchFilter(filter, evt) {
  if (!filter || !evt) return false;
  if (filter.ids && !filter.ids.includes(evt.id)) return false;
  if (filter.kinds && !filter.kinds.includes(evt.kind)) return false;
  if (filter.authors && !filter.authors.includes(evt.pubkey)) return false;
  for (const [key, values] of Object.entries(filter)) {
    if (!key.startsWith("#") || key.length !== 2 || !Array.isArray(values)) continue;
    if (!evt.tags?.some((tag) => tag[0] === key[1] && values.includes(tag[1]))) return false;
  }
  if (filter.since && evt.created_at < filter.since) return false;
  if (filter.until && evt.created_at > filter.until) return false;
  return true;
}

export class MeshRelay extends Relay {
  constructor(pool) {
    super("mesh://local", pool);
    this.subs = new Map();
    this.forwarded = 0;
  }

  connect() {
    if (this.state === "open") return;
    this.state = "open";
    this.pool.status();
    this.flush();
  }

  wake() {
    if (this.state === "closed") return;
    if (this.state !== "open") this.connect();
    else this.flush();
  }

  stored() {
    try { return JSON.parse(globalThis.EchoMesh.all()) || []; } catch { return []; }
  }

  flush() {
    const queue = this.queue;
    this.queue = [];
    queue.forEach((msg) => this.send(msg));
  }

  send(msg) {
    if (msg[0] === "AUTH") return;
    if (msg[0] === "REQ") {
      const id = msg[1];
      const filters = msg.slice(2);
      this.subs.set(id, filters);
      const events = this.stored().filter((evt) => filters.some((filter) => matchFilter(filter, evt)));
      for (const evt of events) this.onMessage(JSON.stringify(["EVENT", id, evt]));
      this.onMessage(JSON.stringify(["EOSE", id]));
      console.log(`[mesh] REQ ${id} answered (${events.length} events)`);
      return;
    }
    if (msg[0] === "CLOSE") {
      this.subs.delete(msg[1]);
      return;
    }
    if (msg[0] !== "EVENT") return;
    const evt = msg[1];
    const known = globalThis.EchoMesh.put(JSON.stringify(evt)) === "0";
    this.onMessage(JSON.stringify(["OK", evt.id, true, ""]));
    console.log(`[mesh] put ${evt.id} ${known ? "known" : "new"}`);
  }

  incoming(evt) {
    console.log(`[mesh] incoming ${evt?.id ?? "?"}`);
    for (const [id, filters] of this.subs) {
      if (filters.some((filter) => matchFilter(filter, evt))) {
        this.onMessage(JSON.stringify(["EVENT", id, evt]));
      }
    }
    if (!verifyEvent(evt)) return;
    for (const relay of this.pool.relays) {
      if (relay === this || relay.state !== "open") continue;
      relay.publish(evt);
      this.forwarded++;
    }
    console.log(`[mesh] forwarded ${evt.id} (${this.forwarded})`);
  }
}
