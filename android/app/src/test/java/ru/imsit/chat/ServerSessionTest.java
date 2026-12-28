package ru.imsit.chat;

import static org.junit.Assert.*;

import org.junit.Test;

import java.io.IOException;

public class ServerSessionTest {
    private final ServerAddress server = new ServerAddress("http://192.168.0.25:8080");
    private static final String HTML = "<html><head><script src=\"/assets/app.js\"></script></head></html>";

    @Test public void trustedServerRequiresFreshProofOnRestartAndResume() {
        ServerSession active = new ServerSession(server, "key", null);
        assertTrue(active.setVerified(true));
        assertTrue(active.ready());
        assertFalse(active.setVerified(true));

        ServerSession restored = new ServerSession(server, "key", active.cacheId.toString());
        assertFalse(restored.ready());
        assertEquals(active.cacheId, restored.cacheId);
        assertTrue(restored.setVerified(true));
        assertTrue(restored.setVerified(false));
        assertFalse(restored.ready());
        assertTrue(restored.setVerified(true));
        assertTrue(restored.ready());
    }

    @Test public void cacheAndTrustStatePrecedeBundledCode() throws IOException {
        ServerSession session = new ServerSession(server, "private-to-android", null);
        String metadata = "<meta name=\"imsit-cache\" content=\"" + session.cacheId + "\">";
        String index = session.index(HTML, "");
        assertTrue(index.contains("<meta name=\"imsit-server\" content=\"pending\">"));
        assertTrue(index.contains(metadata));
        assertTrue(index.indexOf(metadata) < index.indexOf("<script"));
        assertFalse(index.contains(session.key));
        session.setVerified(true);
        assertTrue(session.index(HTML, "").contains("<meta name=\"imsit-server\" content=\"ready\">"));
    }

    @Test public void onlyKnownThemesArePassedToWebView() throws IOException {
        ServerSession session = new ServerSession(server, null, null);
        for (String theme : new String[] {"light", "dark", ""}) {
            assertTrue(session.index(HTML, theme)
                    .contains("<meta name=\"imsit-theme\" content=\"" + theme + "\">"));
        }
        assertFalse(session.index(HTML, "unknown").contains("unknown"));
    }

    @Test(expected = IOException.class) public void neverStartWithoutTrustState() throws IOException {
        new ServerSession(server, "key", null).index("<html><script></script></html>", "");
    }

    @Test public void changingHostPortKeyOrModeReplacesSession() {
        ServerSession session = new ServerSession(server, "key", null);
        assertTrue(session.matches(new ServerAddress(server.origin), "key"));
        assertFalse(session.matches(new ServerAddress("http://192.168.0.30:8080"), "key"));
        assertFalse(session.matches(new ServerAddress("http://192.168.0.25:8081"), "key"));
        assertFalse(session.matches(server, "other"));
        assertFalse(session.matches(server, null));
        assertNotEquals(session.cacheId, new ServerSession(server, "key", null).cacheId);
    }

    @Test public void manualServerDoesNotWaitForDiscovery() {
        ServerSession manual = new ServerSession(server, null, null);
        assertTrue(manual.matches(server, null));
        assertFalse(manual.matches(server, "key"));
        assertTrue(manual.ready());
        assertFalse(manual.setVerified(false));
        assertTrue(manual.ready());
        manual.close();
        assertFalse(manual.ready());
    }
}
