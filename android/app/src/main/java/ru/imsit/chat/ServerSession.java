package ru.imsit.chat;

import java.io.IOException;
import java.util.Objects;
import java.util.UUID;

/** Один выбор сервера. Адрес и ключ неизменны на всё время жизни WebView. */
final class ServerSession {
    final ServerAddress server;
    final String key;
    final UUID cacheId;
    // Устанавливается в UI, читается также из shouldInterceptRequest.
    private volatile boolean ready;

    ServerSession(ServerAddress server, String key, String savedId) {
        this.server = server;
        this.key = key;
        cacheId = savedId == null ? UUID.randomUUID() : UUID.fromString(savedId);
        ready = key == null;
    }

    boolean matches(ServerAddress address, String publicKey) {
        return server.origin.equals(address.origin) && Objects.equals(key, publicKey);
    }

    boolean ready() {
        return ready;
    }

    boolean setVerified(boolean verified) {
        if (key == null || ready == verified) return false;
        ready = verified;
        return true;
    }

    void close() {
        ready = false;
    }

    // В HTML попадают только фиксированные значения и локальный UUID.
    String index(String html, String theme) throws IOException {
        if (!html.contains("<head>")) throw new IOException("Отсутствует head в index.html");
        if (!"light".equals(theme) && !"dark".equals(theme)) theme = "";
        return html.replace("<head>", "<head><meta name=\"imsit-server\" content=\""
                + (ready ? "ready" : "pending") + "\"><meta name=\"imsit-cache\" content=\""
                + cacheId + "\"><meta name=\"imsit-theme\" content=\"" + theme + "\">");
    }
}
