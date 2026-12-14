package io.github.leag1234.echo;

import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Base64;

/**
 * A WebSocket to an onion relay (ws://<name>.onion), through Tor's SOCKS port, the name resolved by Tor.
 * The page's own WebSockets cannot reach onion addresses (the WebView refuses them even through a proxy),
 * so in Tor mode its relay connections to .onion come here (nostr.js, OC_ONION_WS). Text frames only, as
 * Nostr uses; ping answered; a frame is at most 2 MB.
 */
final class OnionSocket {
    interface Events { void open(); void text(String data); void closed(String why); }

    private static final int MAX_FRAME = 2 * 1024 * 1024;
    private final String host;
    private final String path;
    private final Events events;
    private Socket socket;
    private OutputStream out;
    private volatile boolean closed;

    OnionSocket(String url, Events events) throws IOException {
        java.net.URI u = java.net.URI.create(url);
        if (!"ws".equals(u.getScheme()) || u.getHost() == null || !u.getHost().matches("[a-z2-7]{56}\\.onion") || (u.getPort() != -1 && u.getPort() != 80))
            throw new IOException("not an onion relay");
        host = u.getHost();
        path = u.getRawPath() == null || u.getRawPath().isEmpty() ? "/" : u.getRawPath();
        this.events = events;
    }

    void connect(int socksPort) {
        new Thread(() -> {
            try {
                socket = new Socket(new Proxy(Proxy.Type.SOCKS, new InetSocketAddress("127.0.0.1", socksPort)));
                socket.connect(InetSocketAddress.createUnresolved(host, 80), 60000);
                socket.setSoTimeout(0);
                out = socket.getOutputStream();
                InputStream in = socket.getInputStream();
                byte[] keyBytes = new byte[16];
                new SecureRandom().nextBytes(keyBytes);
                String key = Base64.getEncoder().encodeToString(keyBytes);
                String req = "GET " + path + " HTTP/1.1\r\nHost: " + host + "\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                        + "Sec-WebSocket-Key: " + key + "\r\nSec-WebSocket-Version: 13\r\n\r\n";
                synchronized (this) { out.write(req.getBytes(StandardCharsets.US_ASCII)); out.flush(); }
                String head = readHead(in);
                String expect = Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-1")
                        .digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").getBytes(StandardCharsets.US_ASCII)));
                if (!head.startsWith("HTTP/1.1 101") || !head.toLowerCase().contains("sec-websocket-accept: " + expect.toLowerCase()))
                    throw new IOException("handshake refused");
                events.open();
                readFrames(in);
            } catch (Exception e) {
                close();
                events.closed(e.getClass().getSimpleName());
            }
        }, "onion-ws").start();
    }

    private static String readHead(InputStream in) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        int c, n = 0;
        while ((c = in.read()) != -1) {
            b.write(c);
            n = (c == '\r' || c == '\n') ? n + 1 : 0;
            if (n == 4) return b.toString("ISO-8859-1");
            if (b.size() > 16384) throw new IOException("header too long");
        }
        throw new EOFException();
    }

    private void readFrames(InputStream in) throws IOException {
        ByteArrayOutputStream message = new ByteArrayOutputStream();
        while (!closed) {
            int b0 = in.read(), b1 = in.read();
            if (b0 < 0 || b1 < 0) throw new EOFException();
            boolean fin = (b0 & 0x80) != 0;
            int op = b0 & 0x0f;
            long len = b1 & 0x7f;
            if (len == 126) len = (readByte(in) << 8) | readByte(in);
            else if (len == 127) { len = 0; for (int i = 0; i < 8; i++) len = (len << 8) | readByte(in); }
            if (len > MAX_FRAME || message.size() + len > MAX_FRAME) throw new IOException("frame too large");
            byte[] mask = (b1 & 0x80) != 0 ? readFully(in, 4) : null; // servers do not mask, but tolerate it
            byte[] data = readFully(in, (int) len);
            if (mask != null) for (int i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
            if (op == 0x8) { close(); events.closed("closed"); return; }
            if (op == 0x9) { send(0xA, data); continue; } // ping: pong
            if (op == 0xA) continue;
            if (op == 0x1 || op == 0x2 || op == 0x0) {
                message.write(data);
                if (fin) { events.text(message.toString("UTF-8")); message.reset(); }
            }
        }
    }

    private static int readByte(InputStream in) throws IOException { int b = in.read(); if (b < 0) throw new EOFException(); return b; }
    private static byte[] readFully(InputStream in, int n) throws IOException {
        byte[] d = new byte[n];
        int off = 0;
        while (off < n) { int r = in.read(d, off, n - off); if (r < 0) throw new EOFException(); off += r; }
        return d;
    }

    void sendText(String text) {
        try { send(0x1, text.getBytes(StandardCharsets.UTF_8)); } catch (IOException e) { close(); events.closed("send failed"); }
    }

    /** Client frames are masked (RFC 6455). */
    private synchronized void send(int op, byte[] data) throws IOException {
        if (out == null || closed) throw new IOException("not open");
        ByteArrayOutputStream f = new ByteArrayOutputStream();
        f.write(0x80 | op);
        if (data.length < 126) f.write(0x80 | data.length);
        else if (data.length < 65536) { f.write(0x80 | 126); f.write(data.length >> 8); f.write(data.length & 0xff); }
        else { f.write(0x80 | 127); for (int i = 7; i >= 0; i--) f.write((int) (((long) data.length >> (8 * i)) & 0xff)); }
        byte[] mask = new byte[4];
        new SecureRandom().nextBytes(mask);
        f.write(mask);
        for (int i = 0; i < data.length; i++) f.write(data[i] ^ mask[i & 3]);
        out.write(f.toByteArray());
        out.flush();
    }

    void close() {
        if (closed) return;
        closed = true;
        try { if (out != null) send(0x8, new byte[0]); } catch (Exception ignored) {}
        try { if (socket != null) socket.close(); } catch (Exception ignored) {}
    }
}
