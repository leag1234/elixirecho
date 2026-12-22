package io.github.leag1234.echo;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;

/**
 * The photo the camera app takes for Echo ("Camera" in the attach menu): the camera writes it here,
 * in Echo's own cache (content://io.github.leag1234.echo.files/camera/<name>.jpg), then the page reads
 * it like a picked file. Also a file received in a conversation and opened from Echo ("Open"): written
 * decrypted into Echo's cache (content://io.github.leag1234.echo.files/open/<name>), then shown by the app
 * the person picks (a PDF reader…). Not exported: only an app given the URI (write for the camera, read
 * for the WebView or the viewer) can open it. Nothing goes to the gallery. No library: what FileProvider
 * does, for two folders.
 */
public class CameraFiles extends ContentProvider {
    private static volatile String AUTHORITY = "io.github.leag1234.echo.files";

    static File dir(android.content.Context c) {
        File d = new File(c.getCacheDir(), "camera");
        //noinspection ResultOfMethodCallIgnored
        d.mkdirs();
        return d;
    }

    static File openDir(android.content.Context c) {
        File d = new File(c.getCacheDir(), "open");
        //noinspection ResultOfMethodCallIgnored
        d.mkdirs();
        return d;
    }

    static Uri uriFor(File f) { return Uri.parse("content://" + AUTHORITY + "/camera/" + f.getName()); }
    /** A file opened from a conversation: open/<random folder>/<name>. */
    static Uri openUriFor(File f) { return Uri.parse("content://" + AUTHORITY + "/open/" + f.getParentFile().getName() + "/" + Uri.encode(f.getName())); }

    static void delete(File f) {
        File[] in = f.isDirectory() ? f.listFiles() : null;
        if (in != null) for (File x : in) delete(x);
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }

    private File fileOf(Uri uri) throws FileNotFoundException {
        java.util.List<String> seg = uri.getPathSegments();
        String folder = seg.isEmpty() ? "" : seg.get(0);
        String name = uri.getLastPathSegment();
        boolean camera = folder.equals("camera") && seg.size() == 2;
        boolean open = folder.equals("open") && seg.size() == 3 && seg.get(1).matches("[0-9a-f]{16}");
        if (name == null || name.contains("/") || name.startsWith(".") || !(camera || open)) throw new FileNotFoundException(String.valueOf(uri));
        return camera ? new File(dir(getContext()), name) : new File(new File(openDir(getContext()), seg.get(1)), name);
    }

    @Override public boolean onCreate() {
        AUTHORITY = getContext().getPackageName() + ".files";
        return true;
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        return ParcelFileDescriptor.open(fileOf(uri), ParcelFileDescriptor.parseMode(mode));
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] args, String sort) {
        File f;
        try { f = fileOf(uri); } catch (FileNotFoundException e) { return null; }
        MatrixCursor c = new MatrixCursor(new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE});
        c.addRow(new Object[]{f.getName(), f.length()});
        return c;
    }

    @Override public String getType(Uri uri) {
        String name = uri.getLastPathSegment();
        int dot = name == null ? -1 : name.lastIndexOf('.');
        String type = dot < 0 ? null : android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substring(dot + 1).toLowerCase(java.util.Locale.ROOT));
        return type != null ? type : "application/octet-stream";
    }
    @Override public Uri insert(Uri uri, ContentValues values) { return null; }
    @Override public int delete(Uri uri, String selection, String[] args) { return 0; }
    @Override public int update(Uri uri, ContentValues values, String selection, String[] args) { return 0; }
}
