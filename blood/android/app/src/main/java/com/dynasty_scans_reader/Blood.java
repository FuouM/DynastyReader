package com.dynasty_scans_reader;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.util.Log;
import android.webkit.MimeTypeMap;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

/**
 * The Java side of {@code native/host_android.c}. It starts once in a process and outlives any one
 * activity, so downloads go on when the window is rebuilt. Text crosses as UTF-8 bytes, because
 * JNI strings cannot hold every character.
 */
final class Blood {
    private static final String TAG = "DynastyReader";
    /** Blood runs part of its work on the calling thread, and expects a desktop-sized stack. */
    private static final long STACK_BYTES = 8L << 20;

    private static final Handler ui = new Handler(Looper.getMainLooper());
    private static Context app;
    private static volatile MainActivity activity;

    private Blood() {}

    static native int run(byte[] root);
    static native void message(byte[] text);
    static native byte[] page(byte[] path, String[] mime);
    static native String policy();
    static native byte[] asset(byte[] path, int[] status, String[] mime);

    /** Called on the UI thread. */
    static void attach(MainActivity a) {
        activity = a;
        if (app != null) return;
        app = a.getApplicationContext();
        System.loadLibrary("dynasty_reader");
        Thread main = new Thread(null, () -> {
            delete(pickedDir());
            // The Tauri build keeps its data here too.
            int code = run(app.getDataDir().getAbsolutePath().getBytes(StandardCharsets.UTF_8));
            Log.e(TAG, "the backend stopped with code " + code);
        }, "blood-main", STACK_BYTES);
        main.start();
    }

    static void detach(MainActivity a) {
        if (activity != a) return;
        activity = null;
        if (a.isFinishing()) picked(null);
    }

    private static String text(byte[] b) { return new String(b, StandardCharsets.UTF_8); }
    private static byte[] bytes(String s) { return s.getBytes(StandardCharsets.UTF_8); }

    private static MainActivity window() throws IOException {
        MainActivity a = activity;
        if (a == null) throw new IOException("the app has no window");
        return a;
    }

    // ---- called from C ----

    static byte[] describe(Throwable t) {
        String m = t.getMessage();
        return bytes(m == null || m.isEmpty() ? t.getClass().getSimpleName() : m);
    }

    static void post(byte[] js) {
        String script = text(js);
        ui.post(() -> {
            MainActivity a = activity;
            if (a != null) a.runScript(script);
        });
    }

    private static final class Fetch {
        HttpURLConnection conn;
        InputStream in;
        ScheduledFuture<?> deadline;
        volatile boolean late;
    }

    private static final Map<Long, Fetch> fetches = new ConcurrentHashMap<>();
    private static final AtomicLong lastFetch = new AtomicLong();
    private static final ScheduledExecutorService deadlines = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "fetch-deadline");
        t.setDaemon(true);
        return t;
    });

    private static IOException explain(Fetch f, Exception e) {
        return f.late ? new IOException("the request timed out") : new IOException(text(describe(e)));
    }

    /** {@code out} receives the id, the status and the length or -1. Returns {@code etag\nlocation}. */
    static byte[] httpOpen(byte[] method, byte[] url, byte[] headers, byte[] body, long timeoutMs, long[] out) throws IOException {
        Fetch f = new Fetch();
        f.conn = (HttpURLConnection) new URL(text(url)).openConnection();
        int step = (int) Math.min(Math.max(timeoutMs, 1), Integer.MAX_VALUE);
        f.conn.setConnectTimeout(step);
        f.conn.setReadTimeout(step);
        // Blood follows redirects itself, checking each address.
        f.conn.setInstanceFollowRedirects(false);
        f.conn.setUseCaches(false);
        f.conn.setRequestMethod(text(method));
        for (String line : text(headers).split("\n")) {
            int at = line.indexOf(": ");
            if (at > 0) f.conn.setRequestProperty(line.substring(0, at), line.substring(at + 2));
        }
        // The whole request has a deadline, as it had in the Rust build.
        f.deadline = deadlines.schedule(() -> {
            f.late = true;
            f.conn.disconnect();
        }, timeoutMs, TimeUnit.MILLISECONDS);
        try {
            if (body.length > 0) {
                f.conn.setDoOutput(true);
                f.conn.setFixedLengthStreamingMode(body.length);
                try (OutputStream o = f.conn.getOutputStream()) { o.write(body); }
            }
            int status = f.conn.getResponseCode();
            f.in = status >= 400 ? f.conn.getErrorStream() : f.conn.getInputStream();
            long id = lastFetch.incrementAndGet();
            out[0] = id;
            out[1] = status;
            out[2] = f.conn.getContentLengthLong();
            String etag = f.conn.getHeaderField("ETag"), to = f.conn.getHeaderField("Location");
            byte[] meta = bytes((etag == null ? "" : etag) + "\n" + (to == null ? "" : to));
            fetches.put(id, f);
            return meta;
        } catch (IOException | RuntimeException e) {
            f.deadline.cancel(false);
            f.conn.disconnect();
            throw explain(f, e);
        }
    }

    static int httpRead(long id, byte[] into) throws IOException {
        Fetch f = fetches.get(id);
        if (f == null) throw new IOException("the response is closed");
        if (f.in == null) return 0;
        try {
            int n = f.in.read(into);
            if (f.late) throw new IOException();
            return Math.max(n, 0);
        } catch (IOException | RuntimeException e) {
            throw explain(f, e);
        }
    }

    static void httpClose(long id) {
        Fetch f = fetches.remove(id);
        if (f == null) return;
        f.deadline.cancel(false);
        try {
            // A finished body gives its connection back. Anything else is dropped.
            boolean over = f.in == null || f.in.read() < 0;
            if (f.in != null && over) f.in.close();
            if (!over) f.conn.disconnect();
        } catch (IOException | RuntimeException e) {
            f.conn.disconnect();
        }
    }

    static void open(byte[] target) throws IOException {
        String to = text(target);
        if (to.startsWith("/")) throw new IOException("Android does not show app folders to other apps");
        if (!openLink(app, to)) throw new IOException("nothing can open it");
    }

    static boolean openLink(Context from, String url) {
        try {
            from.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            return true;
        } catch (RuntimeException e) {
            return false;
        }
    }

    // ---- picking files ----

    static final int PICK_REQUEST = 7001;
    private static final int SAVE = 1, FOLDER = 2, SEVERAL = 4;

    private static final class Answer { final Intent data; Answer(Intent data) { this.data = data; } }
    private static final LinkedBlockingQueue<Answer> answers = new LinkedBlockingQueue<>();
    private static final Object onePick = new Object();
    /** Where each file waiting to be saved goes, by the path Blood writes. */
    private static final Map<String, Uri> saving = new ConcurrentHashMap<>();
    private static final AtomicLong lastPick = new AtomicLong();

    /** The picker closed. {@code data} is null if nothing was picked. */
    static void picked(Intent data) { answers.offer(new Answer(data)); }

    private static File pickedDir() { return new File(app.getCacheDir(), "picked"); }

    private static void delete(File f) {
        File[] inside = f.listFiles();
        if (inside != null) for (File i : inside) delete(i);
        f.delete();
    }

    private static Intent request(int flags, String name, String filters) {
        Intent i;
        if ((flags & FOLDER) != 0) return new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        if ((flags & SAVE) != 0) {
            i = new Intent(Intent.ACTION_CREATE_DOCUMENT).putExtra(Intent.EXTRA_TITLE, name);
        } else {
            i = new Intent(Intent.ACTION_GET_CONTENT).putExtra(Intent.EXTRA_ALLOW_MULTIPLE, (flags & SEVERAL) != 0);
        }
        i.addCategory(Intent.CATEGORY_OPENABLE);
        List<String> types = new ArrayList<>();
        boolean known = true;
        for (String line : filters.split("\n")) {
            int at = line.indexOf('\t');
            if (at < 0) continue;
            for (String ext : line.substring(at + 1).split(",")) {
                String t = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext.toLowerCase(Locale.ROOT));
                // Android has no type for `cbz` or `db`. Filtering would then hide the wanted files.
                if (t == null) known = false; else if (!types.contains(t)) types.add(t);
            }
        }
        if (!known || types.isEmpty()) return i.setType("*/*");
        if (types.size() == 1) return i.setType(types.get(0));
        return i.setType("*/*").putExtra(Intent.EXTRA_MIME_TYPES, types.toArray(new String[0]));
    }

    /**
     * Blood works with files, and a picked document is not one. So documents are copied into the
     * cache, where they stay until the next start, because an import reads them twice.
     */
    static byte[] pick(int flags, byte[] title, byte[] name, byte[] filters) throws IOException, InterruptedException {
        Intent data;
        synchronized (onePick) {
            MainActivity a = window();
            Intent ask = request(flags, text(name), text(filters));
            answers.clear();
            ui.post(() -> {
                try {
                    a.startActivityForResult(ask, PICK_REQUEST);
                } catch (RuntimeException e) {
                    picked(null);
                }
            });
            data = answers.take().data;
        }
        if (data == null) return new byte[0];
        List<Uri> uris = new ArrayList<>();
        ClipData several = data.getClipData();
        if (several != null) for (int i = 0; i < several.getItemCount(); i++) uris.add(several.getItemAt(i).getUri());
        else if (data.getData() != null) uris.add(data.getData());

        ByteArrayOutputStream out = new ByteArrayOutputStream();
        for (Uri uri : uris) {
            File dir = new File(pickedDir(), Long.toString(lastPick.incrementAndGet()));
            if (!dir.mkdirs()) throw new IOException("no room for the picked file");
            File f;
            if ((flags & FOLDER) != 0) {
                f = copyFolder(uri, dir);
            } else {
                f = new File(dir, nameOf(uri, text(name)));
                if ((flags & SAVE) != 0) saving.put(f.getPath(), uri); else copy(uri, f);
            }
            out.write(bytes(f.getPath()));
            out.write(0);
        }
        return out.toByteArray();
    }

    static void pickedWritten(byte[] path) throws IOException {
        File f = new File(text(path));
        Uri to = saving.remove(f.getPath());
        if (to == null) throw new IOException("the chosen place is gone");
        try (InputStream in = new FileInputStream(f); OutputStream o = app.getContentResolver().openOutputStream(to, "wt")) {
            if (o == null) throw new IOException("the chosen place cannot be written");
            pour(in, o);
        } finally {
            f.delete();
        }
    }

    private static void pour(InputStream in, OutputStream out) throws IOException {
        byte[] part = new byte[65536];
        for (int n; (n = in.read(part)) > 0; ) out.write(part, 0, n);
    }

    private static void copy(Uri from, File to) throws IOException {
        try (InputStream in = app.getContentResolver().openInputStream(from); OutputStream out = new FileOutputStream(to)) {
            if (in == null) throw new IOException("the picked file cannot be read");
            pour(in, out);
        }
    }

    /** A provider can claim any name, so only its last part counts. */
    private static String safe(String name) {
        String s = name == null ? "" : name.substring(name.lastIndexOf('/') + 1).replace('\0', '_').trim();
        return s.isEmpty() || s.equals(".") || s.equals("..") ? "file" : s;
    }

    private static String nameOf(Uri uri, String otherwise) {
        try (Cursor c = app.getContentResolver().query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst() && !c.isNull(0)) return safe(c.getString(0));
        } catch (RuntimeException e) {
            Log.w(TAG, "a picked file has no name", e);
        }
        return safe(otherwise);
    }

    private static File copyFolder(Uri tree, File into) throws IOException {
        ContentResolver files = app.getContentResolver();
        String root = DocumentsContract.getTreeDocumentId(tree);
        File dir = new File(into, nameOf(DocumentsContract.buildDocumentUriUsingTree(tree, root), "folder"));
        if (!dir.mkdirs()) throw new IOException("no room for the picked folder");
        String[] columns = { DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_MIME_TYPE };
        try (Cursor c = files.query(DocumentsContract.buildChildDocumentsUriUsingTree(tree, root), columns, null, null, null)) {
            if (c == null) throw new IOException("the picked folder cannot be read");
            while (c.moveToNext()) {
                String type = c.getString(2);
                // An import takes the pictures of one folder.
                if (type == null || !type.startsWith("image/")) continue;
                copy(DocumentsContract.buildDocumentUriUsingTree(tree, c.getString(0)), new File(dir, safe(c.getString(1))));
            }
        }
        return dir;
    }

    // ---- clipboard ----

    private static ClipboardManager clipboard() { return (ClipboardManager) app.getSystemService(Context.CLIPBOARD_SERVICE); }

    static byte[] clipRead() {
        ClipData c = clipboard().getPrimaryClip();
        if (c == null || c.getItemCount() == 0) return new byte[0];
        CharSequence s = c.getItemAt(0).coerceToText(app);
        return bytes(s == null ? "" : s.toString());
    }

    static void clipWrite(byte[] b) { clipboard().setPrimaryClip(ClipData.newPlainText("DynastyReader", text(b))); }
}
