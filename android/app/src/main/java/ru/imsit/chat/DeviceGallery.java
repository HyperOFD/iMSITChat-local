package ru.imsit.chat;

import android.Manifest;
import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore.Images.Media;
import android.util.Size;
import android.webkit.WebResourceResponse;

import org.json.JSONArray;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;

/** Device-local resources for the bundled WebView. Only expose the last query's opaque IDs. */
final class DeviceGallery {
    static final int REQUEST = 104;
    private static final String PREFIX = "/_device/gallery";
    private final Activity activity;
    private final ContentResolver resolver;
    private volatile Map<String, Uri> photos = Collections.emptyMap();
    private volatile boolean asked;

    DeviceGallery(Activity activity) {
        this.activity = activity;
        resolver = activity.getContentResolver();
    }

    private boolean granted(String permission) {
        return activity.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean authorized() {
        if (Build.VERSION.SDK_INT >= 34 && granted(Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED))
            return true;
        return granted(Build.VERSION.SDK_INT >= 33 ? Manifest.permission.READ_MEDIA_IMAGES
                : Manifest.permission.READ_EXTERNAL_STORAGE);
    }

    void requestAccess() {
        if (Build.VERSION.SDK_INT < 29) return;
        asked = true;
        String[] permissions;
        if (Build.VERSION.SDK_INT >= 34) {
            permissions = new String[]{Manifest.permission.READ_MEDIA_IMAGES,
                    Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED};
        } else {
            permissions = new String[]{Build.VERSION.SDK_INT >= 33
                    ? Manifest.permission.READ_MEDIA_IMAGES : Manifest.permission.READ_EXTERNAL_STORAGE};
        }
        activity.requestPermissions(permissions, REQUEST);
    }

    private WebResourceResponse listing(String status, Map<String, Uri> items) {
        photos = items;
        String json = "{\"status\":\"" + status + "\",\"ids\":" + new JSONArray(items.keySet()) + "}";
        return response("application/json", new ByteArrayInputStream(json.getBytes(StandardCharsets.UTF_8)));
    }

    private synchronized WebResourceResponse recent() {
        if (Build.VERSION.SDK_INT < 29) return listing("system", Collections.emptyMap());
        if (!authorized()) return listing(asked ? "system" : "permission", Collections.emptyMap());
        Map<String, Uri> items = new LinkedHashMap<>();
        String filter = Media.MIME_TYPE + " IN ('image/jpeg','image/webp','image/png') AND "
                + Media.SIZE + " BETWEEN 1 AND 15728640 AND " + Media.IS_PENDING + " = 0";
        try (Cursor cursor = resolver.query(Media.EXTERNAL_CONTENT_URI, new String[]{Media._ID},
                filter, null, Media.DATE_ADDED + " DESC, " + Media._ID + " DESC")) {
            while (cursor != null && items.size() < 36 && cursor.moveToNext()) {
                items.put(UUID.randomUUID().toString(),
                        ContentUris.withAppendedId(Media.EXTERNAL_CONTENT_URI, cursor.getLong(0)));
            }
        } catch (RuntimeException e) {
            return listing("system", Collections.emptyMap());
        }
        return listing("ready", items);
    }

    WebResourceResponse serve(String path) {
        if (PREFIX.equals(path)) return recent();
        if (Build.VERSION.SDK_INT < 29 || !authorized()) return missing();
        String[] parts = path.split("/");
        if (parts.length != 5 || !"gallery".equals(parts[2])) return missing();
        Uri uri = photos.get(parts[3]);
        if (uri == null) return missing();
        try {
            if ("thumbnail".equals(parts[4])) {
                Bitmap bitmap = resolver.loadThumbnail(uri, new Size(320, 320), null);
                try {
                    ByteArrayOutputStream output = new ByteArrayOutputStream();
                    if (!bitmap.compress(Bitmap.CompressFormat.JPEG, 82, output)) return missing();
                    return response("image/jpeg", new ByteArrayInputStream(output.toByteArray()));
                } finally {
                    bitmap.recycle();
                }
            }
            if ("photo".equals(parts[4])) {
                String type = resolver.getType(uri);
                if (type == null || !type.matches("image/(jpeg|png|webp)")) return missing();
                InputStream stream = resolver.openInputStream(uri);
                if (stream != null) return response(type, stream);
            }
        } catch (IOException | RuntimeException ignored) {
            // Access may have changed, or the item may have been deleted after listing.
        }
        return missing();
    }

    private WebResourceResponse response(String type, InputStream stream) {
        return new WebResourceResponse(type, null, 200, "OK",
                Collections.singletonMap("Cache-Control", "no-store"), stream);
    }

    private WebResourceResponse missing() {
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found",
                Collections.singletonMap("Cache-Control", "no-store"), null);
    }
}
