package ru.imsit.chat;

import android.os.Build;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.Proxy;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.Signature;
import java.security.spec.X509EncodedKeySpec;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Enumeration;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/** Запускается вне UI. Поиск не использует WebView и его сеанс. */
final class LanDiscovery {
    static final int PORT = 45871;
    private static final String PROTOCOL = "iMSITChat/1 ";
    private static final int MAX_RESULTS = 5;

    static final class Match {
        final ServerAddress server;
        final String key;

        Match(ServerAddress server, String key) {
            this.server = server;
            this.key = key;
        }
    }

    static List<Match> find(ServerAddress previous, String trustedKey, boolean choose, String recent,
                            Runnable previousUnavailable) {
        List<Match> matches = new ArrayList<>();
        if (!choose && previous.isLanIp()) {
            Match old = verify(previous);
            if (old != null && (trustedKey == null || trustedKey.equals(old.key))) {
                matches.add(old);
                return matches;
            }
            // Не оставляем доступ к прежнему адресу на время поиска другого IP.
            if (trustedKey != null) previousUnavailable.run();
        }
        Set<String> candidates = discover();
        // Если точка доступа блокирует broadcast, проверяем только ранее
        // подтверждённые адреса этого сервера. Подсеть не перебираем.
        if (trustedKey != null) {
            for (String saved : recent.split(",")) {
                if (!saved.isEmpty() && !saved.equals(previous.origin)) candidates.add(saved);
            }
        }
        if (choose && previous.isLanIp()) candidates.add(previous.origin);
        for (String origin : candidates) {
            if (Thread.currentThread().isInterrupted()) break;
            Match match = verify(new ServerAddress(origin));
            if (match == null) continue;
            if (choose || trustedKey == null || trustedKey.equals(match.key)) {
                matches.add(match);
                if (!choose && trustedKey != null) break;
            }
        }
        return matches;
    }

    private static String nonce() {
        return UUID.randomUUID().toString().replace("-", "");
    }

    private static Set<String> discover() {
        Set<String> results = new LinkedHashSet<>();
        List<DatagramSocket> sockets = new ArrayList<>();
        String token = nonce();
        byte[] question = (PROTOCOL + "find " + token).getBytes(StandardCharsets.US_ASCII);
        try {
            // Основная сеть телефона при раздаче может быть мобильной. Посылаем
            // запрос с адреса каждого локального интерфейса, включая точку доступа.
            Enumeration<NetworkInterface> all = NetworkInterface.getNetworkInterfaces();
            while (all != null && all.hasMoreElements()) {
                NetworkInterface network = all.nextElement();
                for (InterfaceAddress link : network.getInterfaceAddresses()) {
                    InetAddress address = link.getAddress();
                    if (!(address instanceof Inet4Address) || !address.isSiteLocalAddress()
                            || link.getBroadcast() == null) continue;
                    try {
                        DatagramSocket socket = openSocket(address);
                        sockets.add(socket);
                        send(socket, question, link.getBroadcast());
                    } catch (IOException | SecurityException ignored) {
                        // Интерфейс мог отключиться во время поиска.
                    }
                }
            }
            if (sockets.isEmpty()) sockets.add(openSocket(null));
            boolean emulator = "ranchu".equals(Build.HARDWARE) || "goldfish".equals(Build.HARDWARE);
            InetAddress broadcast = InetAddress.getByName("255.255.255.255");
            for (int attempt = 0; attempt < 2; attempt++) {
                for (DatagramSocket socket : sockets) {
                    send(socket, question, broadcast);
                    // Виртуальная сеть Android Studio не передаёт broadcast на компьютер.
                    if (emulator) send(socket, question, InetAddress.getByName("10.0.2.2"));
                }
                long until = System.nanoTime() + 700_000_000L;
                while (System.nanoTime() < until) {
                    for (DatagramSocket socket : sockets) {
                        if (Thread.currentThread().isInterrupted()) return results;
                        DatagramPacket packet = new DatagramPacket(new byte[128], 128);
                        try {
                            socket.receive(packet);
                            String origin = parse(packet, token);
                            if (origin != null) results.add(origin);
                            if (results.size() >= MAX_RESULTS) return results;
                        } catch (IOException | SecurityException ignored) {
                            // Ожидаем ответы остальных интерфейсов до общего тайм-аута.
                        }
                    }
                }
                if (!results.isEmpty()) break;
            }
        } catch (IOException | SecurityException ignored) {
            // Ручное подключение доступно и в сетях без broadcast.
        } finally {
            for (DatagramSocket socket : sockets) socket.close();
        }
        return results;
    }

    private static DatagramSocket openSocket(InetAddress local) throws IOException {
        DatagramSocket socket = new DatagramSocket(new InetSocketAddress(local, 0));
        try {
            socket.setBroadcast(true);
            socket.setSoTimeout(90);
            return socket;
        } catch (IOException | SecurityException error) {
            socket.close();
            throw error;
        }
    }

    private static void send(DatagramSocket socket, byte[] request, InetAddress target) {
        try {
            socket.send(new DatagramPacket(request, request.length, target, PORT));
        } catch (IOException | SecurityException ignored) {
            // Сеть может разрешать только один из двух вариантов broadcast.
        }
    }

    static String parse(DatagramPacket packet, String token) {
        InetAddress sender = packet.getAddress();
        if (packet.getPort() != PORT || !(sender instanceof Inet4Address)
                || !sender.isSiteLocalAddress()) return null;
        String answer = new String(packet.getData(), packet.getOffset(), packet.getLength(),
                StandardCharsets.US_ASCII);
        String prefix = PROTOCOL + token + " ";
        if (!answer.startsWith(prefix)) return null;
        String port = answer.substring(prefix.length());
        if (!port.matches("[1-9][0-9]{0,4}") || Integer.parseInt(port) > 65535) return null;
        // Адрес берём только из пакета, сервер может объявить лишь номер порта.
        return "http://" + sender.getHostAddress() + ("80".equals(port) ? "" : ":" + port);
    }

    static Match verify(ServerAddress server) {
        if (!server.isLanIp()) return null;
        String challenge = nonce();
        HttpURLConnection http = null;
        try {
            URL url = new URL(server.origin + "/api/discovery?nonce=" + challenge);
            http = (HttpURLConnection) url.openConnection(Proxy.NO_PROXY);
            http.setConnectTimeout(750);
            http.setReadTimeout(1000);
            http.setInstanceFollowRedirects(false);
            http.setUseCaches(false);
            if (http.getResponseCode() != 200) return null;
            try (InputStream stream = http.getInputStream()) {
                ByteArrayOutputStream body = new ByteArrayOutputStream();
                byte[] bytes = new byte[512];
                long deadline = System.nanoTime() + 1_500_000_000L;
                int n;
                while ((n = stream.read(bytes)) != -1) {
                    if (body.size() + n > 512 || System.nanoTime() > deadline) return null;
                    body.write(bytes, 0, n);
                }
                return checkProof(server, challenge, body.toString("US-ASCII"));
            }
        } catch (IOException | SecurityException ignored) {
            return null;
        } finally {
            if (http != null) http.disconnect();
        }
    }

    static Match checkProof(ServerAddress server, String challenge, String proof) {
        String[] parts = proof.split(" ", -1);
        if (parts.length != 2) return null;
        try {
            X509EncodedKeySpec spec = new X509EncodedKeySpec(Base64.getDecoder().decode(parts[0]));
            Signature verifier = Signature.getInstance("SHA256withECDSA");
            verifier.initVerify(KeyFactory.getInstance("EC").generatePublic(spec));
            verifier.update((PROTOCOL + challenge + " " + server.origin)
                    .getBytes(StandardCharsets.US_ASCII));
            return verifier.verify(Base64.getDecoder().decode(parts[1]))
                    ? new Match(server, parts[0]) : null;
        } catch (IllegalArgumentException | GeneralSecurityException ignored) {
            return null;
        }
    }
}
