// What changed, in a few words, for the people who use Echo. Shown once after an update (main.js), and the
// source of CHANGELOG.md and of the README's "What's new" (tools/changelog.js, English).
// Newest first. One entry per version worth a word: 2 to 4 short lines, in the seven languages. `id` grows by one.
export const NEWS = [
  {
    id: 6, date: "2027-01-02",
    notes: {
      en: ["No more \"Not sent\" alert when you have sent nothing: Echo tries again by itself what it sends in the background.", "Joining a group, or a new chat on a linked device, no longer fails for good when the network drops."],
      fr: ["Plus d'alerte « Pas envoyé » quand vous n'avez rien envoyé : Echo réessaie seul ce qu'il envoie en arrière-plan.", "L'entrée dans un groupe, ou une nouvelle conversation sur un appareil lié, n'échoue plus pour de bon si le réseau coupe."],
      de: ["Keine Meldung „Nicht gesendet“ mehr, wenn du nichts gesendet hast: Was Echo im Hintergrund sendet, versucht es selbst erneut.", "Der Beitritt zu einer Gruppe oder ein neuer Chat auf einem verknüpften Gerät scheitert nicht mehr endgültig, wenn das Netz ausfällt."],
      nl: ["Geen melding \"Niet verzonden\" meer als je niets hebt verstuurd: wat Echo op de achtergrond verstuurt, probeert het zelf opnieuw.", "Lid worden van een groep, of een nieuw gesprek op een gekoppeld apparaat, mislukt niet meer definitief als het netwerk wegvalt."],
      es: ["Ya no aparece «No enviado» cuando no has enviado nada: Echo reintenta solo lo que envía en segundo plano.", "Entrar en un grupo, o una conversación nueva en un dispositivo vinculado, ya no falla para siempre si se corta la red."],
      it: ["Niente più avviso \"Non inviato\" quando non hai inviato nulla: Echo riprova da solo ciò che invia in background.", "L'ingresso in un gruppo, o una nuova conversazione su un dispositivo collegato, non fallisce più per sempre se cade la rete."],
      zh: ["没有发送任何内容时，不再出现“未发送”提示：Echo 会自动重试后台发送的内容。", "网络中断时，加入群组或在已关联设备上出现新对话，不再彻底失败。"],
    },
  },
  {
    id: 5, date: "2027-01-02",
    notes: {
      en: ["Information channels: a post by a newly named moderator is no longer lost when it arrives too early."],
      fr: ["Canaux d'information : la publication d'un modérateur tout juste nommé ne se perd plus si elle arrive trop tôt."],
      de: ["Informationskanäle: Ein Beitrag eines gerade ernannten Moderators geht nicht mehr verloren, wenn er zu früh ankommt."],
      nl: ["Informatiekanalen: een bericht van een pas benoemde moderator gaat niet meer verloren als het te vroeg aankomt."],
      es: ["Canales de información: la publicación de un moderador recién nombrado ya no se pierde si llega demasiado pronto."],
      it: ["Canali informativi: il post di un moderatore appena nominato non va più perso se arriva troppo presto."],
      zh: ["信息频道：刚被任命的主持人发布的内容即使提前到达，也不会再丢失。"],
    },
  },
  {
    id: 4, date: "2027-01-02",
    notes: {
      en: ["On a phone, Enter starts a new line; the button sends. On a computer, Enter still sends.", "The keyboard stays open after a message is sent."],
      fr: ["Sur téléphone, Entrée va à la ligne ; le bouton envoie. Sur ordinateur, Entrée envoie toujours.", "Le clavier reste ouvert après l'envoi d'un message."],
      de: ["Auf dem Handy beginnt die Eingabetaste eine neue Zeile; gesendet wird mit der Schaltfläche. Am Computer sendet sie weiterhin.", "Die Tastatur bleibt nach dem Senden offen."],
      nl: ["Op een telefoon begint Enter een nieuwe regel; de knop verstuurt. Op een computer verstuurt Enter nog steeds.", "Het toetsenbord blijft open na het versturen van een bericht."],
      es: ["En el teléfono, Intro empieza una línea nueva; el botón envía. En el ordenador, Intro sigue enviando.", "El teclado sigue abierto después de enviar un mensaje."],
      it: ["Sul telefono, Invio va a capo; il pulsante invia. Sul computer, Invio continua a inviare.", "La tastiera resta aperta dopo l'invio di un messaggio."],
      zh: ["在手机上，回车键换行，点按钮发送；在电脑上，回车键仍然发送。", "发送消息后键盘保持打开。"],
    },
  },
  {
    id: 3, date: "2027-01-02",
    notes: {
      en: ["Searching public channels works every time, and the ones you follow are marked.", "This list of changes shows again for people who follow a channel.", "On a computer: a chat's actions, \"Delete chat\" included, are behind the … button of the list; the buttons of a message can be reached with the keyboard.", "Accent colours are visible again in Appearance."],
      fr: ["La recherche de canaux publics marche à chaque fois, et ceux que vous suivez sont signalés.", "Cette liste des nouveautés s'affiche de nouveau pour ceux qui suivent un canal.", "Sur ordinateur : les actions d'une conversation, dont la suppression, sont derrière le bouton … de la liste ; les boutons des messages s'atteignent au clavier.", "Les couleurs d'accent sont de nouveau visibles dans Apparence."],
      de: ["Die Suche nach öffentlichen Kanälen klappt jedes Mal, und abonnierte Kanäle sind markiert.", "Diese Liste der Neuerungen erscheint wieder für alle, die einem Kanal folgen.", "Am Computer: Die Aktionen eines Chats, auch das Löschen, stehen hinter der Taste … in der Liste; die Tasten an Nachrichten sind per Tastatur erreichbar.", "Die Akzentfarben sind unter Darstellung wieder sichtbar."],
      nl: ["Zoeken naar openbare kanalen werkt elke keer, en kanalen die je volgt zijn gemarkeerd.", "Deze lijst met nieuws is weer te zien voor wie een kanaal volgt.", "Op een computer: de acties van een gesprek, ook verwijderen, zitten achter de knop … in de lijst; de knoppen bij berichten zijn met het toetsenbord te bereiken.", "De accentkleuren zijn weer zichtbaar bij Weergave."],
      es: ["La búsqueda de canales públicos funciona siempre, y los que sigues están marcados.", "Esta lista de novedades vuelve a mostrarse a quienes siguen un canal.", "En un ordenador: las acciones de una conversación, también eliminarla, están en el botón … de la lista; los botones de los mensajes se alcanzan con el teclado.", "Los colores de acento vuelven a verse en Apariencia."],
      it: ["La ricerca dei canali pubblici funziona ogni volta, e quelli che segui sono segnalati.", "Questo elenco delle novità si vede di nuovo anche per chi segue un canale.", "Su un computer: le azioni di una conversazione, compresa l'eliminazione, sono dietro il pulsante … dell'elenco; i pulsanti dei messaggi si raggiungono con la tastiera.", "I colori sono di nuovo visibili in Aspetto."],
      zh: ["每次都能正常搜索公开频道，已关注的频道会有标记。", "关注了频道的人也能重新看到这份更新说明。", "在电脑上：对话的操作（包括删除）在列表的“…”按钮中；消息旁的按钮可用键盘选中。", "外观中的强调色重新可见。"],
    },
  },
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
