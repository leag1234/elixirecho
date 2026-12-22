package io.github.leag1234.echo;

import android.content.Context;
import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStreamWriter;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** The events carried for nearby Echo phones: one JSON event per line, at most 24 h old. */
public class MeshStore {
    private static final long MAX_AGE_MS = 24L * 3600_000;
    private static final long MAX_BYTES = 20L * 1024 * 1024;
    private static final int MAX_EVENT_BYTES = 64 * 1024;
    private static final int MAX_PER_PUBKEY = 300;

    private static MeshStore singleton;

    private final File file;
    private final List<String> events = new ArrayList<>(); // JSON, newest first
    private final Map<String, String> byId = new HashMap<>();
    private final Map<String, Integer> perPubkey = new HashMap<>();
    private long bytes;
    private long generation;

    private MeshStore(Context context) {
        File dir = new File(context.getFilesDir(), "mesh");
        //noinspection ResultOfMethodCallIgnored
        dir.mkdirs();
        file = new File(dir, "events.jsonl");
        load();
    }

    static synchronized MeshStore get(Context context) {
        if (singleton == null) singleton = new MeshStore(context.getApplicationContext());
        return singleton;
    }

    private void load() {
        String[] lines = file.exists() && file.isFile() ? readFile().split("\n") : new String[0];
        long cutoff = System.currentTimeMillis() - MAX_AGE_MS;
        List<JSONObject> loaded = new ArrayList<>();
        for (String line : lines) {
            line = line.trim();
            if (line.isEmpty()) continue;
            try {
                JSONObject evt = new JSONObject(line);
                if (evt.getLong("created_at") * 1000L >= cutoff) loaded.add(evt);
            } catch (Exception ignored) { }
        }
        loaded.sort((a, b) -> Long.compare(b.optLong("created_at"), a.optLong("created_at")));
        for (JSONObject evt : loaded) {
            try { add(evt, evt.toString()); } catch (Exception ignored) { }
        }
        prune(false);
    }

    private String readFile() {
        try {
            byte[] all = java.nio.file.Files.readAllBytes(file.toPath());
            return new String(all, StandardCharsets.UTF_8);
        } catch (Exception e) { return ""; }
    }

    private void add(JSONObject evt, String json) throws org.json.JSONException {
        String id = evt.getString("id");
        if (byId.containsKey(id)) return;
        events.add(0, json);
        byId.put(id, json);
        bytes += json.getBytes(StandardCharsets.UTF_8).length;
        String pubkey = evt.optString("pubkey", "");
        perPubkey.merge(pubkey, 1, Integer::sum);
        generation++;
    }

    private void removeOldest(String pubkey) {
        for (int i = events.size() - 1; i >= 0; i--) {
            try {
                JSONObject evt = new JSONObject(events.get(i));
                if (pubkey == null || evt.getString("pubkey").equals(pubkey)) {
                    String json = events.remove(i);
                    byId.remove(evt.getString("id"));
                    bytes -= json.getBytes(StandardCharsets.UTF_8).length;
                    String key = evt.optString("pubkey", "");
                    Integer count = perPubkey.get(key);
                    if (count == null || count <= 1) perPubkey.remove(key);
                    else perPubkey.put(key, count - 1);
                    return;
                }
            } catch (Exception ignored) { }
        }
    }

    private void prune(boolean rewrite) {
        long cutoff = System.currentTimeMillis() - MAX_AGE_MS;
        boolean changed = false;
        for (int i = events.size() - 1; i >= 0; i--) {
            try {
                JSONObject evt = new JSONObject(events.get(i));
                if (evt.getLong("created_at") * 1000L >= cutoff) continue;
                String json = events.remove(i);
                byId.remove(evt.getString("id"));
                bytes -= json.getBytes(StandardCharsets.UTF_8).length;
                Integer count = perPubkey.get(evt.optString("pubkey", ""));
                if (count == null || count <= 1) perPubkey.remove(evt.optString("pubkey", ""));
                else perPubkey.put(evt.optString("pubkey", ""), count - 1);
                changed = true;
            } catch (Exception ignored) { }
        }
        while (bytes > MAX_BYTES && !events.isEmpty()) { removeOldest(null); changed = true; }
        if (changed || rewrite) write();
    }

    private void write() {
        File tmp = new File(file.getParentFile(), "events.jsonl.tmp");
        try (OutputStreamWriter out = new OutputStreamWriter(new FileOutputStream(tmp), StandardCharsets.UTF_8)) {
            for (String json : events) { out.write(json); out.write('\n'); }
            out.flush();
            if (file.exists()) //noinspection ResultOfMethodCallIgnored
                file.delete();
            if (!tmp.renameTo(file)) throw new IllegalStateException("rename failed");
        } catch (Exception e) {
            //noinspection ResultOfMethodCallIgnored
            tmp.delete();
            android.util.Log.e("EchoMesh", "store write failed: " + e);
        }
    }

    synchronized boolean put(String json) {
        if (json == null || json.getBytes(StandardCharsets.UTF_8).length > MAX_EVENT_BYTES) return false;
        try {
            JSONObject evt = new JSONObject(json);
            String id = evt.optString("id", "");
            if (!id.matches("[0-9a-f]{64}") || byId.containsKey(id)) return false;
            if (evt.getLong("created_at") * 1000L < System.currentTimeMillis() - MAX_AGE_MS) return false;
            add(evt, json);
            String pubkey = evt.optString("pubkey", "");
            while (perPubkey.getOrDefault(pubkey, 0) > MAX_PER_PUBKEY) removeOldest(pubkey);
            boolean rewrite = bytes > MAX_BYTES;
            while (bytes > MAX_BYTES) removeOldest(null);
            if (rewrite) write();
            else append(json);
            return true;
        } catch (Exception e) { return false; }
    }

    private void append(String json) {
        try (OutputStreamWriter out = new OutputStreamWriter(new FileOutputStream(file, true), StandardCharsets.UTF_8)) {
            out.write(json);
            out.write('\n');
        } catch (Exception e) { android.util.Log.e("EchoMesh", "store append failed: " + e); }
    }

    synchronized String all() {
        JSONArray array = new JSONArray();
        for (String json : events) {
            try { array.put(new JSONObject(json)); } catch (Exception ignored) { }
        }
        return array.toString();
    }

    /** Ids, newest first: a peer is told about the events most likely to be exchanged right now. */
    synchronized List<String> idsSince() {
        List<String> ids = new ArrayList<>();
        for (String json : newestFirst(new ArrayList<>(events))) {
            try { ids.add(new JSONObject(json).getString("id")); } catch (Exception ignored) { }
        }
        return ids;
    }

    synchronized List<String> events() { return new ArrayList<>(events); }

    /** The order events leave in: small ones first (messages, call signals), newest first; big ones
     *  (files, group commits) after. A link cut by the sync timeout then never holds back a call's ring. */
    synchronized List<String> eventsForSync() {
        List<String> small = new ArrayList<>(), big = new ArrayList<>();
        for (String json : events) (json.length() <= SMALL_EVENT ? small : big).add(json);
        List<String> out = newestFirst(small);
        out.addAll(newestFirst(big));
        return out;
    }

    private static final int SMALL_EVENT = 8192;

    private static List<String> newestFirst(List<String> list) {
        java.util.Map<String, Long> at = new java.util.HashMap<>();
        for (String json : list) {
            long t = 0;
            try { t = new JSONObject(json).optLong("created_at", 0); } catch (Exception ignored) { }
            at.put(json, t);
        }
        list.sort((a, b) -> Long.compare(at.get(b), at.get(a)));
        return list;
    }

    synchronized long generation() { return generation; }

    synchronized int count() { return events.size(); }

    synchronized void clear() {
        events.clear();
        byId.clear();
        perPubkey.clear();
        bytes = 0;
        generation++;
        File tmp = new File(file.getParentFile(), "events.jsonl.tmp");
        //noinspection ResultOfMethodCallIgnored
        tmp.delete();
        //noinspection ResultOfMethodCallIgnored
        file.delete();
    }
}
