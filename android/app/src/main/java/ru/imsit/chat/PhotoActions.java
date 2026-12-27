package ru.imsit.chat;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.ClipData;
import android.provider.MediaStore;
import android.net.Uri;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebView;
import android.widget.Toast;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Future;

/** System picker, camera, and authorized downloads from this WebView’s server. */
final class PhotoActions extends WebChromeClient {
    private static final int PICK = 101;
    private static final int SAVE = 102;
    private static final int CAPTURE = 103;
    private static final int GRANTS = Intent.FLAG_GRANT_READ_URI_PERMISSION
            | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
    private final Activity activity;
    private final ServerSession session;
    private final ServerAddress server;
    private final ExecutorService worker;
    private ValueCallback<Uri[]> chooser;
    private Uri capture;
    private String saveId;
    private String saveType;
    private Future<?> download;
    private boolean closed;

    PhotoActions(Activity activity, ServerSession session, ExecutorService worker) {
        this.activity = activity;
        this.session = session;
        this.server = session.server;
        this.worker = worker;
    }

    @Override
    public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                     FileChooserParams params) {
        String page = view.getUrl();
        if (closed || chooser != null || page == null || !server.contains(Uri.parse(page))
                || params.getMode() != FileChooserParams.MODE_OPEN) return false;
        chooser = callback;
        boolean image = false;
        for (String type : params.getAcceptTypes()) {
            if (type.startsWith("image/")) image = true;
        }
        try {
            if (image && params.isCaptureEnabled()) {
                capture = CaptureProvider.create(activity);
                Intent intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE)
                        .putExtra(MediaStore.EXTRA_OUTPUT, capture).addFlags(GRANTS);
                intent.setClipData(ClipData.newRawUri("photo", capture));
                activity.startActivityForResult(intent, CAPTURE);
            } else {
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                        .addCategory(Intent.CATEGORY_OPENABLE)
                        .setType(image ? "image/*" : "*/*");
                if (image) intent.putExtra(Intent.EXTRA_MIME_TYPES,
                        new String[]{"image/jpeg", "image/png", "image/webp"});
                activity.startActivityForResult(intent, PICK);
            }
        } catch (ActivityNotFoundException | IOException | SecurityException e) {
            discardCapture();
            finishPick(null);
            notifyUser("Не удалось открыть камеру или выбор файла.");
        }
        return true;
    }

    void save(Uri target) {
        String id = target.getLastPathSegment();
        if (closed || saveId != null || id == null || !id.matches("[1-9][0-9]{0,9}")) return;
        if (!session.ready()) {
            notifyUser("Для скачивания нужна связь с сервером.");
            return;
        }
        if (download != null && !download.isDone()) {
            notifyUser("Дождитесь сохранения предыдущего вложения.");
            return;
        }
        saveId = id;
        boolean photo = "photo".equals(target.getHost());
        saveType = photo ? "image/webp" : "application/octet-stream";
        String name = photo ? "photo-" + id + ".webp" : target.getQueryParameter("name");
        if (name == null || name.trim().isEmpty() || name.length() > 255) name = "file-" + id;
        name = name.replace('/', '_').replace((char) 92, '_').replaceAll("\\p{Cntrl}", "_");
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType(saveType)
                .putExtra(Intent.EXTRA_TITLE, name);
        try {
            activity.startActivityForResult(intent, SAVE);
        } catch (ActivityNotFoundException e) {
            saveId = null;
            notifyUser("Не удалось выбрать место для сохранения.");
        }
    }

    void result(int request, int result, Intent data) {
        Uri uri = result == Activity.RESULT_OK && data != null ? data.getData() : null;
        if (uri != null && !"content".equals(uri.getScheme())) uri = null;
        if (request == CAPTURE && capture != null) {
            File file = CaptureProvider.resolve(activity, capture);
            if (result == Activity.RESULT_OK && file.length() > 0) {
                activity.revokeUriPermission(capture, GRANTS);
                Uri original = capture;
                capture = null;
                finishPick(original);
            } else {
                discardCapture();
                finishPick(null);
                if (result == Activity.RESULT_OK) notifyUser("Камера не сохранила фотографию.");
            }
        } else if (request == PICK) {
            if (uri != null && CaptureProvider.AUTHORITY.equals(uri.getAuthority())) uri = null;
            finishPick(uri);
        } else if (request == SAVE && saveId != null) {
            String id = saveId;
            saveId = null;
            if (uri == null) return;
            String url = server.origin + "/api/attachments/" + id + "?download=true";
            String cookie = CookieManager.getInstance().getCookie(url);
            if (cookie == null) {
                notifyUser("Войдите в аккаунт для скачивания.");
                return;
            }
            Uri destination = uri;
            String expectedType = saveType;
            download = worker.submit(() -> {
                try {
                    copyAttachment(url, cookie, destination, expectedType);
                    notifyUser("Вложение сохранено.");
                } catch (IOException | SecurityException e) {
                    notifyUser("Не удалось сохранить вложение. Попробуйте ещё раз.");
                }
            });
        }
    }

    private void copyAttachment(String url, String cookie, Uri destination,
                                String expectedType) throws IOException {
        // Системный выбор файла приостанавливает Activity. Перед отправкой cookie
        // подтверждаем адрес заново, независимо от порядка result и onResume.
        if (session.key != null) {
            LanDiscovery.Match match = LanDiscovery.verify(server);
            if (match == null || !session.matches(match.server, match.key)) throw new IOException();
        }
        if (Thread.currentThread().isInterrupted()) throw new IOException();
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        try {
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            connection.setConnectTimeout(10000);
            connection.setReadTimeout(20000);
            connection.setRequestProperty("Cookie", cookie);
            if (connection.getResponseCode() != 200
                    || !expectedType.equals(connection.getContentType())) throw new IOException();
            try (InputStream source = connection.getInputStream();
                 OutputStream target = activity.getContentResolver().openOutputStream(destination)) {
                if (target == null) throw new IOException();
                byte[] buffer = new byte[16384];
                int n;
                long total = 0;
                while ((n = source.read(buffer)) != -1) {
                    total += n;
                    if (Thread.currentThread().isInterrupted() || total > 32L * 1024 * 1024)
                        throw new IOException();
                    target.write(buffer, 0, n);
                }
                if (total == 0) throw new IOException();
            }
        } finally {
            connection.disconnect();
        }
    }

    private void notifyUser(String message) {
        activity.runOnUiThread(() -> {
            if (!closed) Toast.makeText(activity, message, Toast.LENGTH_SHORT).show();
        });
    }

    private void finishPick(Uri uri) {
        ValueCallback<Uri[]> pending = chooser;
        chooser = null;
        if (pending != null) pending.onReceiveValue(uri == null ? null : new Uri[]{uri});
    }

    private void discardCapture() {
        if (capture == null) return;
        activity.revokeUriPermission(capture, GRANTS);
        CaptureProvider.resolve(activity, capture).delete();
        capture = null;
    }

    void close() {
        closed = true;
        discardCapture();
        finishPick(null);
        saveId = null;
        if (download != null) download.cancel(true);
    }
}
