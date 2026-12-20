import { groupPeers, matchPeer } from "../src/peers.js";

const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
const telTail = (x) => String(x || "").replace(/\D/g, "").slice(-9); // as in main.js
const me = { me: true };
const conv = (id, name, people, ts) => ({ id, kind: "group", name, people, messages: ts ? [{ ts }] : [] });

const groups = [
  conv("g1", "Group A", [me, { person: "shared", name: "Olivier", avatar: "o" }, { person: "direct", name: "Direct" }, { person: "bot", name: "Bot", bot: true }], 2),
  conv("g2", "Group B", [me, { person: "shared", name: "Olivier", avatar: "o" }, { person: "gael", name: "Gaël Duval" }], 3),
  { ...conv("g3", "Removed", [me, { person: "ghost", name: "Ghost" }], 4), removed: true },
  { kind: "direct", people: [me, { person: "direct", name: "Direct" }] },
];
const invites = [{ groupConvId: "g1", person: "shared", contact: { tel: "+33612345678" } }];
const peers = groupPeers(groups, invites);

check(peers.length === 2, "two group peers, without the direct peer, bot, or removed group");
const olivier = peers.find((p) => p.person === "shared");
check(olivier?.conv.id === "g2", "the shared person starts from the group with the latest message");
check(olivier?.groups.join(",") === "Group B,Group A", "the latest group is first");
check(olivier?.tels[0] === "+33612345678", "the invite's phone number is kept");
check(matchPeer({ name: "Olivier Martin", tels: ["06 12 34 56 78"], emails: [] }, peers, telTail)?.peer === olivier, "the phone number matches");
check(!matchPeer({ name: "Someone Else", tels: ["06 99 88 77 66"], emails: [] }, peers, telTail), "another phone number does not match");
check(!matchPeer({ name: "Nobody", tels: [], emails: [] }, [{ person: "z", name: "Zed", tels: [""], emails: [] }], telTail), "an empty number never matches");
check(matchPeer({ name: "gael  duval", tels: [], emails: [] }, peers, telTail)?.sure === true, "accents and spaces do not block a full-name match");
const one = matchPeer({ name: "Olivier Martin", tels: [], emails: [] }, [{ person: "x", name: "Olivier", tels: [], emails: [] }], telTail);
check(one?.sure === false, "one matching first name is possible but not sure");
check(!matchPeer({ name: "Olivier Martin", tels: [], emails: [] }, [{ person: "x", name: "Olivier", tels: [], emails: [] }, { person: "y", name: "olivier", tels: [], emails: [] }], telTail), "two same first names do not match");
console.log("GROUP PEERS OK");
