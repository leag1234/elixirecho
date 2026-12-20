// People met in groups, without a direct conversation yet.
export function groupPeers(convs, invites = []) {
  const direct = new Set(convs.filter((c) => c.kind === "direct" && !c.removed)
    .map((c) => c.people?.find((p) => !p.me)?.person).filter(Boolean));
  const groups = convs.filter((c) => c.kind === "group" && !c.removed && !c.left);
  const byPerson = new Map();
  for (const conv of groups) {
    for (const p of conv.people || []) {
      if (p.me || p.bot || direct.has(p.person)) continue;
      const ts = conv.messages?.at(-1)?.ts || 0;
      const old = byPerson.get(p.person);
      if (!old) byPerson.set(p.person, { person: p.person, name: p.name, avatar: p.avatar, conv, groups: [conv.name], tels: [], emails: [] });
      else {
        old.groups.push(conv.name);
        if (ts > (old.conv.messages?.at(-1)?.ts || 0)) { old.conv = conv; old.name = p.name; old.avatar = p.avatar; }
      }
    }
  }
  const groupIds = new Set(groups.map((c) => c.id));
  for (const invite of invites) {
    if (!groupIds.has(invite.groupConvId) || !invite.contact) continue;
    const peer = byPerson.get(invite.person);
    if (!peer) continue;
    if (invite.contact.tel && !peer.tels.includes(invite.contact.tel)) peer.tels.push(invite.contact.tel);
    if (invite.contact.email && !peer.emails.includes(invite.contact.email)) peer.emails.push(invite.contact.email);
  }
  return [...byPerson.values()].map((peer) => {
    const names = [...new Set(peer.groups)];
    return { ...peer, groups: [peer.conv.name, ...names.filter((n) => n !== peer.conv.name)] };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

const normName = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

// Which group peer an address book entry is, and how sure that match is. telTail: the part of a phone
// number that is compared (main.js: its last 9 digits), so "06 12…" and "+33 6 12…" are the same number.
export function matchPeer(bookPerson, peers, telTail) {
  const sameTel = (a, b) => { const x = telTail(a); return !!x && x === telTail(b); };
  const byTel = peers.find((p) => p.tels.some((pt) => (bookPerson.tels || []).some((bt) => sameTel(bt, pt))));
  if (byTel) return { peer: byTel, sure: true };
  const byMail = peers.find((p) => p.emails.some((pe) => (bookPerson.emails || []).some((be) => pe.toLowerCase() === String(be).toLowerCase())));
  if (byMail) return { peer: byMail, sure: true };
  const name = normName(bookPerson.name);
  const byName = peers.find((p) => normName(p.name) === name);
  if (byName) return { peer: byName, sure: true };
  const first = name.split(" ")[0];
  const byFirst = peers.filter((p) => { const n = normName(p.name); return n && !n.includes(" ") && n === first; });
  if (byFirst.length === 1) return { peer: byFirst[0], sure: false };
  return null;
}
