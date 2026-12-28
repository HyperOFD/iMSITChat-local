package ru.imsit.chat;

import android.content.SharedPreferences;
import android.content.res.AssetManager;
import android.net.Uri;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import java.util.function.Consumer;

final class ChatContent extends WebViewClient {
    private final AssetManager assets;
    private final ServerSession session;
    private final ServerAddress server;
    private final SharedPreferences preferences;
    private final Runnable openSettings;

    private final Runnable pageReady;
    private final Consumer<Uri> saveAttachment;
    private final DeviceGallery gallery;

    ChatContent(AssetManager assets, ServerSession session, SharedPreferences preferences,
                Runnable openSettings, Runnable pageReady,
                Consumer<Uri> saveAttachment, DeviceGallery gallery) {
        this.saveAttachment = saveAttachment;
        this.gallery = gallery;
        this.pageReady = pageReady;
        this.assets = assets;
        this.session = session;
        this.server = session.server;
        this.preferences = preferences;
        this.openSettings = openSettings;
    }

    @Override
    public void doUpdateVisitedHistory(WebView view, String url, boolean reload) {
        String route = Uri.parse(url).getFragment();
        if ("/dialogs".equals(route) || "/login".equals(route)) {
            CookieManager.getInstance().flush();
        }
    }

    @Override
    public void onPageFinished(WebView view, String url) {
        pageReady.run();
    }

    @Override
    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        Uri target = request.getUrl();
        if (request.isForMainFrame() && request.hasGesture() && target.toString().equals("imsitchat://server")) {
            openSettings.run();
            return true;
        }
        if (request.isForMainFrame() && request.hasGesture()
                && "imsitchat://gallery".equals(target.toString())) {
            gallery.requestAccess();
            return true;
        }
        if (request.isForMainFrame() && request.hasGesture() && "imsitchat".equals(target.getScheme())
                && ("file".equals(target.getAuthority()) || "photo".equals(target.getAuthority()))
                && target.getEncodedPath() != null && target.getEncodedPath().matches("/[1-9][0-9]{0,9}")) {
            saveAttachment.accept(target);
            return true;
        }
        return !server.contains(target) || !"/".equals(target.getEncodedPath());
    }

    @Override
    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        Uri target = request.getUrl();
        String path = target.getEncodedPath();
        if (!server.contains(target) || path == null) return missing();
        if (!request.isForMainFrame() && request.getMethod().equals("POST")
                && (path.equals("/_device/theme/light") || path.equals("/_device/theme/dark"))) {
            // This callback runs off the UI thread. Persist before acknowledging the change.
            if (!preferences.edit().putString("theme", target.getLastPathSegment()).commit())
                return missing();
            return new WebResourceResponse("text/plain", "UTF-8", 204, "No Content",
                    Collections.singletonMap("Cache-Control", "no-store"), null);
        }
        if (!request.isForMainFrame() && path.startsWith("/api/")) {
            if (session.ready()) return null;
            return new WebResourceResponse("text/plain", "UTF-8", 503, "Offline",
                    Collections.singletonMap("Cache-Control", "no-store"), null);
        }
        if (!request.getMethod().equals("GET")) return missing();

        if (!request.isForMainFrame() && path.startsWith("/_device/")) return gallery.serve(path);
        boolean index = "/".equals(path);
        if (!index && (request.isForMainFrame() || !path.matches("/assets/[A-Za-z0-9_.-]+"))) return missing();
        try {
            InputStream stream = index ? openIndex() : assets.open(path.substring(1));
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", "no-store");
            headers.put("X-Content-Type-Options", "nosniff");
            String socketOrigin = server.origin.replaceFirst("^http", "ws");
            headers.put("Content-Security-Policy", "default-src 'self'; img-src 'self' blob:; script-src 'self'; style-src 'self' 'unsafe-inline'; "
                    + "connect-src 'self' " + socketOrigin + "; frame-src 'none'; object-src 'none'; base-uri 'none'");
            return new WebResourceResponse(index ? "text/html" : mime(path), index ? "UTF-8" : null,
                    200, "OK", headers, stream);
        } catch (IOException e) {
            return missing();
        }
    }

    private InputStream openIndex() throws IOException {
        StringBuilder html = new StringBuilder();
        try (InputStreamReader input = new InputStreamReader(
                assets.open("index.html"), StandardCharsets.UTF_8)) {
            char[] buffer = new char[1024];
            int n;
            while ((n = input.read(buffer)) != -1) html.append(buffer, 0, n);
        }
        String index = session.index(html.toString(), preferences.getString("theme", ""));
        return new ByteArrayInputStream(index.getBytes(StandardCharsets.UTF_8));
    }

    private static String mime(String path) {
        if (path.endsWith(".js")) return "text/javascript";
        if (path.endsWith(".css")) return "text/css";
        if (path.endsWith(".woff2")) return "font/woff2";
        if (path.endsWith(".woff")) return "font/woff";
        return "application/octet-stream";
    }

    private static WebResourceResponse missing() {
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found",
                Collections.emptyMap(), null);
    }
}
