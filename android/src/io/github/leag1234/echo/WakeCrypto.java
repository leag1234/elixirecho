package io.github.leag1234.echo;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Base64;

import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.AlgorithmParameters;
import java.security.KeyFactory;
import java.security.PrivateKey;
import java.security.PublicKey;
import java.security.spec.ECGenParameterSpec;
import java.security.spec.ECParameterSpec;
import java.security.spec.ECPoint;
import java.security.spec.ECPrivateKeySpec;
import java.security.spec.ECPublicKeySpec;
import java.util.Arrays;

import javax.crypto.Cipher;
import javax.crypto.KeyAgreement;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * Reads a wake-up (RFC 8291, aes128gcm): contacts' Echo encrypt it to this device's push keys, so the
 * push servers see nothing. It says only whether it is a call ({"c":1}) or anything else ({"c":0}), so
 * that a call can ring even while the phone is locked and Echo's page is not running. The keys come from
 * the page (pushKeys), in Echo's private storage.
 */
final class WakeCrypto {
    private WakeCrypto() {}

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences("wake", Context.MODE_PRIVATE); }

    static void setKeys(Context c, String d, String auth, String pub) {
        prefs(c).edit().putString("d", d).putString("auth", auth).putString("pub", pub).apply();
    }

    /** true when the wake-up says "a call". Never throws: anything unreadable is not a call. */
    static boolean isCall(Context c, byte[] body) {
        try {
            String s = decrypt(c, body);
            return s != null && s.replace(" ", "").contains("\"c\":1");
        } catch (Exception e) {
            android.util.Log.w("Echo", "wake-up not readable: " + e.getClass().getSimpleName() + " " + e.getMessage());
            return false;
        }
    }

    static byte[] b64u(String s) { return Base64.decode(s, Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP); }

    static String decrypt(Context c, byte[] body) throws Exception {
        SharedPreferences p = prefs(c);
        String dS = p.getString("d", null), authS = p.getString("auth", null), pubS = p.getString("pub", null);
        if (dS == null || authS == null || pubS == null || body == null || body.length < 21 + 65 + 17) return null;
        byte[] salt = Arrays.copyOfRange(body, 0, 16);
        int idlen = body[20] & 0xff;
        if (idlen != 65 || body.length < 21 + idlen + 17) return null;
        byte[] asPublic = Arrays.copyOfRange(body, 21, 21 + idlen);
        byte[] ct = Arrays.copyOfRange(body, 21 + idlen, body.length);
        byte[] uaPublic = b64u(pubS), auth = b64u(authS);

        AlgorithmParameters ap = AlgorithmParameters.getInstance("EC");
        ap.init(new ECGenParameterSpec("secp256r1"));
        ECParameterSpec spec = ap.getParameterSpec(ECParameterSpec.class);
        KeyFactory kf = KeyFactory.getInstance("EC");
        PrivateKey priv = kf.generatePrivate(new ECPrivateKeySpec(new BigInteger(1, b64u(dS)), spec));
        PublicKey sender = kf.generatePublic(new ECPublicKeySpec(new ECPoint(
                new BigInteger(1, Arrays.copyOfRange(asPublic, 1, 33)), new BigInteger(1, Arrays.copyOfRange(asPublic, 33, 65))), spec));
        KeyAgreement ka = KeyAgreement.getInstance("ECDH");
        ka.init(priv);
        ka.doPhase(sender, true);
        byte[] ecdh = ka.generateSecret();

        byte[] info = concat("WebPush: info\0".getBytes(StandardCharsets.US_ASCII), uaPublic, asPublic);
        byte[] ikm = hkdf(auth, ecdh, info, 32);
        byte[] cek = hkdf(salt, ikm, "Content-Encoding: aes128gcm\0".getBytes(StandardCharsets.US_ASCII), 16);
        byte[] nonce = hkdf(salt, ikm, "Content-Encoding: nonce\0".getBytes(StandardCharsets.US_ASCII), 12);
        Cipher gcm = Cipher.getInstance("AES/GCM/NoPadding");
        gcm.init(Cipher.DECRYPT_MODE, new SecretKeySpec(cek, "AES"), new GCMParameterSpec(128, nonce));
        byte[] plain = gcm.doFinal(ct);
        int end = plain.length - 1;
        while (end >= 0 && plain[end] == 0) end--; // padding, then the 0x02 delimiter
        if (end < 0 || plain[end] != 2) return null;
        return new String(plain, 0, end, StandardCharsets.UTF_8);
    }

    static byte[] hkdf(byte[] salt, byte[] ikm, byte[] info, int len) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(salt, "HmacSHA256"));
        byte[] prk = mac.doFinal(ikm);
        mac.init(new SecretKeySpec(prk, "HmacSHA256"));
        mac.update(info);
        mac.update((byte) 1);
        return Arrays.copyOf(mac.doFinal(), len);
    }

    static byte[] concat(byte[]... parts) {
        int n = 0;
        for (byte[] p : parts) n += p.length;
        byte[] out = new byte[n];
        int i = 0;
        for (byte[] p : parts) { System.arraycopy(p, 0, out, i, p.length); i += p.length; }
        return out;
    }
}
