// What changed, in a few words, for the people who use Echo. Shown once after an update (main.js), and the
// source of CHANGELOG.md and of the README's "What's new" (tools/changelog.js, English).
// Newest first. One entry per version worth a word: 2 to 4 short lines, in the seven languages. `id` grows by one.
export const NEWS = [
  {
    id: 2, date: "2027-01-01",
    notes: {
      en: ["Photos and files have new servers: one of the two had begun to refuse them.", "No more alert about file servers when Echo opens without a network."],
      fr: ["Photos et fichiers ont de nouveaux serveurs : l'un des deux s'était mis à les refuser.", "Plus d'alerte sur les serveurs de fichiers quand Echo s'ouvre sans réseau."],
      de: ["Neue Server für Fotos und Dateien: Einer der beiden nahm sie nicht mehr an.", "Keine Meldung mehr über Dateiserver, wenn Echo ohne Netz startet."],
      nl: ["Nieuwe servers voor foto's en bestanden: een van de twee weigerde ze.", "Geen melding meer over bestandsservers als Echo zonder netwerk opent."],
      es: ["Nuevos servidores para fotos y archivos: uno de los dos había empezado a rechazarlos.", "Ya no aparece una alerta sobre los servidores de archivos al abrir Echo sin red."],
      it: ["Nuovi server per foto e file: uno dei due aveva iniziato a rifiutarli.", "Nessun avviso sui server di file quando Echo si apre senza rete."],
      zh: ["照片和文件改用新的服务器：原来两台中的一台开始拒收。", "无网络时打开 Echo，不再弹出文件服务器的提示。"],
    },
  },
  {
    id: 1, date: "2027-01-01",
    notes: {
      en: ["After an update, Echo now tells you what changed.", "The passcode screen is clearer.", "An invitation nobody answered can be deleted: press and hold it.", "Pinned and archived chats are the same on all your linked devices."],
      fr: ["Après une mise à jour, Echo vous dit ce qui a changé.", "L'écran du code d'accès est plus clair.", "Une invitation restée sans réponse peut être supprimée : appuyez longuement dessus.", "Les conversations épinglées et archivées sont les mêmes sur tous vos appareils liés."],
      de: ["Nach einem Update sagt dir Echo jetzt, was sich geändert hat.", "Die Seite für den Sperrcode ist klarer.", "Eine unbeantwortete Einladung lässt sich löschen: gedrückt halten.", "Angeheftete und archivierte Chats sind auf allen verknüpften Geräten gleich."],
      nl: ["Na een update vertelt Echo je nu wat er is veranderd.", "Het scherm voor de toegangscode is duidelijker.", "Een uitnodiging zonder antwoord kun je verwijderen: houd hem ingedrukt.", "Vastgezette en gearchiveerde gesprekken zijn hetzelfde op al je gekoppelde apparaten."],
      es: ["Tras una actualización, Echo te dice qué ha cambiado.", "La pantalla del código de acceso es más clara.", "Una invitación sin respuesta se puede eliminar: mantenla pulsada.", "Las conversaciones fijadas y archivadas son las mismas en todos tus dispositivos vinculados."],
      it: ["Dopo un aggiornamento, Echo ti dice che cosa è cambiato.", "La schermata del codice di sblocco è più chiara.", "Un invito rimasto senza risposta si può eliminare: tienilo premuto.", "Le conversazioni fissate e archiviate sono le stesse su tutti i tuoi dispositivi collegati."],
      zh: ["更新后，Echo 会告诉你有哪些变化。", "密码设置页面更清晰了。", "无人回应的邀请可以删除：长按即可。", "置顶和归档的对话在所有已关联设备上保持一致。"],
    },
  },
];

// The official channel (also in the README and on the website: change all three together).
export const OFFICIAL_CHANNEL = "AQbvoClymKeJKiZTSjQSsisOszA_Wqc-bwxhMpEtT8IxyrT6tNzt4UtcpRlU-RtquQAAAAA";

export const notesIn = (n, lang) => n.notes[lang] || n.notes.en;
// The entry to show after an update: the newest one, unless already seen or older than this person's Echo.
export function unseenNews(seen, since, news = NEWS) {
  const n = news[0];
  return n && n.id > (seen || 0) && Date.parse(n.date) > (since || 0) ? n : null;
}
