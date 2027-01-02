#!/usr/bin/env bash
# Every check of Echo in one command (needs deno and python3; Chrome for the browser selftest).
#   tools/test-all.sh          quick: languages, contrast, strict mode, bots, notifications,
#                              post-quantum, browser selftest (about 12 minutes, public relays)
#   tools/test-all.sh full     + 14-person post-quantum group, HTTP bridge (Python bot); Tor mode when
#                              TOR_SOCKS_PORT points to a running Tor
# Tests run one after another (the public relays throttle bursts). Exit code 0 only if all pass.
set -u
cd "$(dirname "$0")/.."
MODE="${1:-quick}"
LOGS="$(mktemp -d)"
# The suite runs against a local relay (tools/test-relay.js): no burst of test traffic on public relays,
# which rate-limit and then block an address that sends too much. PUBLIC=1 uses the real relays instead
# (do it rarely). Mozilla's push service and the public file servers are still used, lightly.
if [ "${PUBLIC:-}" != "1" ]; then
  P="${PART:-1}"; P="${P%/*}" # each part has its own ports
  RELAY_PORT=$((7700 + (P - 1) * 30 + RANDOM % 30))
  deno run --allow-net --allow-read --config bots/deno.json tools/test-relay.js "$RELAY_PORT" >/dev/null 2>&1 &
  RELAY_PID=$!
  trap 'kill $RELAY_PID 2>/dev/null' EXIT
  export OC_TEST_RELAY="ws://127.0.0.1:$RELAY_PORT"
  sleep 1
  echo "relays: local test relay ($OC_TEST_RELAY)"
else
  echo "relays: PUBLIC"
fi
DENO_NET="deno run --allow-net --allow-read --allow-write --allow-env --allow-run --config bots/deno.json"
PASS=(); FAIL=()

# PART=2/3 runs only one step in three (the 2nd, 5th…): three runs side by side cover the whole suite.
STEP=0
step() { # step <name> <marker> <command…>
  local name="$1" marker="$2"; shift 2
  STEP=$((STEP + 1))
  [ -n "${PART:-}" ] && [ $(((STEP - 1) % ${PART#*/} + 1)) -ne "${PART%/*}" ] && return
  local t0=$SECONDS
  printf '%-34s ' "$name"
  if "$@" >"$LOGS/$name.log" 2>&1 && grep -q "$marker" "$LOGS/$name.log"; then
    printf 'ok   %4ss\n' $((SECONDS - t0)); PASS+=("$name")
  else
    printf 'FAIL %4ss  (log: %s)\n' $((SECONDS - t0)) "$LOGS/$name.log"; FAIL+=("$name")
    tail -5 "$LOGS/$name.log" | sed 's/^/    /'
  fi
}

for l in en fr de nl es it zh; do step "i18n-$l" "0 problem" deno run --allow-read web/app/dev/i18n-check.js "$l"; done
step "contact cards (vCard)" "VCARD OK" deno run web/app/dev/test-vcard.js
step "relays: each subscription once" "REQ ONCE OK" deno run --config bots/deno.json web/app/dev/test-req-once.js
step "relays: dead socket found on waking" "WAKE PROBE OK" deno run --config bots/deno.json web/app/dev/test-wake-probe.js
step "relays: known events not checked again" "CATCHUP COST OK" deno run --config bots/deno.json web/app/dev/test-catchup-cost.js
step "Web Push encryption (RFC 8291)" "WEBPUSH OK" deno run web/app/dev/test-webpush.js
step "contrast (4 themes)" "ALL CONTRAST CHECKS PASS" python3 tools/tokens.py
step "sending (slow relay)" "SEND OK" $DENO_NET web/app/dev/test-send.js
step "network back late" "NETWORK RETRY OK" $DENO_NET web/app/dev/test-network-retry.js
step "zero wait" "ZERO WAIT OK" $DENO_NET web/app/dev/test-zero-wait.js
step "mesh relay" "MESH RELAY OK" deno run --allow-read --config bots/deno.json web/app/dev/test-mesh-relay.js
step "BLE call choice" "BLE CALL CHOICE OK" deno run --allow-read --config bots/deno.json web/app/dev/test-ble-call-choice.js
step "group peers" "GROUP PEERS OK" deno run --allow-read web/app/dev/test-group-peers.js
step "invitation message at once" "PEEK FAST OK" $DENO_NET web/app/dev/test-peek-fast.js
step "user action before key renewals" "QUEUE PRIORITY OK" $DENO_NET web/app/dev/test-queue-priority.js
step "strict mode" "STRICT OK" $DENO_NET web/app/dev/test-strict.js
step "bots" "BOTS OK" bash -c "cd bots && deno run --allow-net --allow-read --allow-write --allow-env --config deno.json test-bots.js"
step "notifications (Mozilla push)" "PUSH OK" $DENO_NET web/app/dev/test-push.js
step "post-quantum" "PQ OK" $DENO_NET web/app/dev/test-pq.js
step "linked device: code, contacts" "LINK BOOK OK" $DENO_NET web/app/dev/test-link-book.js
step "linked device: pins and archives" "LINK LIST OK" $DENO_NET web/app/dev/test-link-list.js
step "a 1:1 stays between two people" "TWO PEOPLE OK" $DENO_NET web/app/dev/test-two-people.js
step "protocol attacks (review 2026-12)" "ATTACKS OK" $DENO_NET web/app/dev/test-attacks.js
step "lost commit, member left behind" "REJOIN OK" $DENO_NET web/app/dev/test-rejoin.js
step "file servers out of reach: nothing lost" "QUIET FILES OK" $DENO_NET web/app/dev/test-quiet-files.js
step "private conversation with a group member" "DM INVITE OK" $DENO_NET web/app/dev/test-dm-invite.js
step "a group's picture" "GROUP PIC OK" $DENO_NET web/app/dev/test-group-pic.js
step "renaming a conversation" "RENAME OK" $DENO_NET web/app/dev/test-rename.js
step "handing a group over" "HANDOVER OK" $DENO_NET web/app/dev/test-handover.js
step "group invitation link" "GROUP LINK OK" $DENO_NET web/app/dev/test-group-link.js
step "push: a linked device wakes the others" "PUSH LINKED OK" $DENO_NET web/app/dev/test-push-linked.js
step "a device closed while the group changed" "OFFLINE DEVICE OK" $DENO_NET web/app/dev/test-offline-device.js
step "deleted before it arrived" "EARLY OK" $DENO_NET web/app/dev/test-early.js
step "posts in groups" "POSTS OK" $DENO_NET web/app/dev/test-posts.js
step "information channels" "CHANNELS OK" $DENO_NET web/app/dev/test-channels.js
step "information channels: reactions before their post" "CHANNEL EARLY OK" $DENO_NET web/app/dev/test-channel-early.js
step "information channel attacks" "CHANNEL ATTACKS OK" $DENO_NET web/app/dev/test-channels-attacks.js
step "public channel directory" "CHANNEL DIR OK\|CHANNEL DIR SKIPPED" $DENO_NET web/app/dev/test-channel-dir.js
step "Tor mode: relays and networks" "TOR MIXED OK" $DENO_NET web/app/dev/test-tor-mixed.js

# Browser selftest: a local static server and headless Chrome.
P="${PART:-1}"; P="${P%/*}"
PORT=$((8900 + (P - 1) * 30 + RANDOM % 30))
python3 -m http.server "$PORT" --bind 127.0.0.1 --directory web >/dev/null 2>&1 &
SERVER=$!
sleep 1
step "browser selftest" "SELFTEST OK\|SELFTEST SKIPPED" deno run --allow-run --allow-net --allow-env --allow-read --allow-write tools/selftest-headless.js "http://127.0.0.1:$PORT/app/dev/selftest.html"
step "QR scanner" "SCAN OK\|SCAN SKIPPED" deno run -A --config bots/deno.json web/app/dev/test-scan.js "http://127.0.0.1:$PORT/app/"
step "invitation from a computer" "SEND DESKTOP OK\|SEND DESKTOP SKIPPED" deno run -A web/app/dev/test-send-desktop.js "http://127.0.0.1:$PORT/app/"
step "Android browser: the app first" "GETAPP OK\|GETAPP SKIPPED" deno run -A web/app/dev/test-getapp.js "http://127.0.0.1:$PORT/app/"
step "Android: a choice, not a wall" "INSTALL CHOICE OK\|INSTALL CHOICE SKIPPED" deno run -A --config bots/deno.json web/app/dev/test-install-choice.js "http://127.0.0.1:$PORT/app/"
step "browser → app, nothing to do" "TRANSFER OK\|TRANSFER SKIPPED" deno run -A --config bots/deno.json web/app/dev/test-transfer.js "http://127.0.0.1:$PORT/app/"
step "iPhone: Safari → home screen" "IOS MOVE OK\|IOS MOVE SKIPPED" deno run -A --config bots/deno.json web/app/dev/test-ios-move.js "http://127.0.0.1:$PORT/app/"
step "a photo from a phone" "ATTACH OK\|ATTACH SKIPPED" deno run -A --config bots/deno.json web/app/dev/test-attach.js "http://127.0.0.1:$PORT/app/"
step "conversations: scroll, archive, delete" "CONVLIST OK\|CONVLIST SKIPPED" deno run -A --config bots/deno.json web/app/dev/test-convlist.js "http://127.0.0.1:$PORT/app/"
step "keyboard, colours, menus" "KEYBOARD OK\|KEYBOARD SKIPPED" deno run -A --config bots/deno.json web/app/dev/test-keyboard.js "http://127.0.0.1:$PORT/app/"
step "news and notices" "NEWS OK\|NEWS SKIPPED" deno run -A --config bots/deno.json web/app/dev/test-news.js "http://127.0.0.1:$PORT/app/"
step "changelog" "CHANGELOG OK" deno run --allow-read tools/changelog.js --check
step "passcode" "PASSCODE OK\|PASSCODE SKIPPED" deno run -A --config bots/deno.json web/app/dev/test-passcode.js "http://127.0.0.1:$PORT/app/"
step "deleting a waiting invitation" "INVITE DELETE OK\|INVITE DELETE SKIPPED" deno run -A --config bots/deno.json web/app/dev/test-invite-delete.js "http://127.0.0.1:$PORT/app/"
step "conversations: pin to the top" "PIN OK\|PIN SKIPPED" deno run -A --config bots/deno.json web/app/dev/test-pin.js "http://127.0.0.1:$PORT/app/"
step "who is who in a group" "GROUP MEMBER OK\|GROUP MEMBER SKIPPED" deno run -A --config bots/deno.json web/app/dev/test-group-member.js "http://127.0.0.1:$PORT/app/"
step "opening files, photo viewer" "OPEN FILE OK\|OPEN FILE SKIPPED" deno run -A --config bots/deno.json web/app/dev/test-open-file.js "http://127.0.0.1:$PORT/app/"
step "pasting and dropping files" "PASTE OK\|PASTE SKIPPED" deno run -A --config bots/deno.json web/app/dev/test-paste.js "http://127.0.0.1:$PORT/app/"
step "profile photo" "AVATAR OK\|AVATAR SKIPPED" deno run -A --config bots/deno.json web/app/dev/test-avatar.js "http://127.0.0.1:$PORT/app/"
step "avatar picker" "AVATAR PICKER OK\|AVATAR PICKER SKIPPED" deno run -A --config bots/deno.json web/app/dev/test-avatar-picker.js "http://127.0.0.1:$PORT/app/"
step "edit and delete" "EDIT OK\|EDIT SKIPPED" deno run -A --config bots/deno.json web/app/dev/test-edit-delete.js "http://127.0.0.1:$PORT/app/"
step "conversation header" "CHAT HEADER OK\|CHAT HEADER SKIPPED" deno run -A --config bots/deno.json web/app/dev/test-chat-header.js "http://127.0.0.1:$PORT/app/"
step "posts: the screen" "POSTS UI OK\|POSTS UI SKIPPED" deno run -A --config bots/deno.json web/app/dev/test-posts-ui.js "http://127.0.0.1:$PORT/app/"
step "information channels: the screen" "CHANNELS UI OK\|CHANNELS UI SKIPPED" deno run -A --config bots/deno.json web/app/dev/test-channels-ui.js "http://127.0.0.1:$PORT/app/"
step "channel: scrolling, posting; reply button under the mouse" "CHANNEL SCROLL OK\|CHANNEL SCROLL SKIPPED" deno run -A --config bots/deno.json web/app/dev/test-channel-scroll.js "http://127.0.0.1:$PORT/app/"
step "public channel directory: the screen" "CHANNEL DIR UI OK\|CHANNEL DIR UI SKIPPED" deno run -A --config bots/deno.json web/app/dev/test-channel-dir-ui.js "http://127.0.0.1:$PORT/app/"
step "in-app browser: open the full link" "INAPP OK\|INAPP SKIPPED" deno run -A web/app/dev/test-inapp-open.js "http://127.0.0.1:$PORT/app/"
step "storage: one record per conversation" "CONVSTORE OK" deno run --config bots/deno.json web/app/dev/test-convstore.js
step "storage: lost value set aside" "STORE LOST OK" deno run -A web/app/dev/test-store-lost.js "http://127.0.0.1:$PORT/app/"
step "invitation: answered early, waiting screen can be left" "JOIN BACK OK" deno run -A --config bots/deno.json web/app/dev/test-join-back.js "http://127.0.0.1:$PORT/app/"
step "payment requests (euros)" "PAY OK\|PAY SKIPPED" deno run -A --config bots/deno.json web/app/dev/test-pay.js "http://127.0.0.1:$PORT/app/"
step "links, forwarding, search" "FORWARD OK\|FORWARD SKIPPED" deno run -A --config bots/deno.json web/app/dev/test-forward.js "http://127.0.0.1:$PORT/app/"
step "notification choices" "NOTIFY SETTINGS OK\|NOTIFY SETTINGS SKIPPED" deno run -A --config bots/deno.json web/app/dev/test-notify-settings.js "http://127.0.0.1:$PORT/app/"
step "notifications that say something" "BG NOTIFY OK" deno run -A --config bots/deno.json web/app/dev/test-bg-notify.js "http://127.0.0.1:$PORT/app/"
step "group call (mesh, 4 people)" "GROUP CALL OK\|GROUP CALL SKIPPED" deno run -A --config bots/deno.json web/app/dev/test-group-call.js "http://127.0.0.1:$PORT/app/"
step "group call: video to those who show it, relaying" "CALL RELAY OK" deno run -A --config bots/deno.json web/app/dev/test-group-call-relay.js "http://127.0.0.1:$PORT/app/"
kill "$SERVER" 2>/dev/null

if [ "$MODE" = "full" ]; then
  step "post-quantum group of 14" "PQ BIG OK" $DENO_NET web/app/dev/test-pq-big.js
  # HTTP bridge with the Python oracle bot.
  BDIR="$(mktemp -d)"
  python3 -I bots/examples/oracle.py >"$LOGS/oracle.log" 2>&1 & ORACLE=$!
  deno run --allow-net --allow-read --allow-write --allow-env --config bots/deno.json bots/kit/bridge.js --name Oracle --avatar 🔮 \
    --description "Ask" --command "ask:Ask" --command "dice:Roll" --command "flip:Flip" --webhook http://127.0.0.1:5001/ --port 8790 --data "$BDIR" >"$LOGS/bridge.log" 2>&1 & BRIDGE=$!
  sleep 5
  step "HTTP bridge (Python bot)" "BRIDGE OK" deno run --allow-net --config bots/deno.json bots/test-bridge.js http://127.0.0.1:8790
  kill "$ORACLE" "$BRIDGE" 2>/dev/null
  if [ -n "${TOR_SOCKS_PORT:-}" ]; then
    python3 -I web/app/dev/tor-forward.py "$TOR_SOCKS_PORT" 9301=bitcoinr6de5lkvx4tpwdmzrdfdpla5sya2afwpcabjup2xpi5dulbad.onion 9302=gnostr2jnapk72mnagq3cuykfon73temzp77hcbncn4silgt77boruid.onion >/dev/null 2>&1 & FWD=$!
    sleep 2
    step "Tor mode" "TOR OK" deno run --allow-net --config bots/deno.json web/app/dev/test-tor.js
    kill "$FWD" 2>/dev/null
  else
    echo "Tor mode                           skipped (set TOR_SOCKS_PORT)"
  fi
fi

echo
echo "${#PASS[@]} passed, ${#FAIL[@]} failed${FAIL[*]:+: ${FAIL[*]}}"
[ "${#FAIL[@]}" -eq 0 ]
