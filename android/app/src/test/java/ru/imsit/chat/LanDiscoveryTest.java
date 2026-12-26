package ru.imsit.chat;

import static org.junit.Assert.*;

import org.junit.Test;

import java.net.DatagramPacket;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.util.Base64;

public class LanDiscoveryTest {
    private static final String NONCE = "0123456789abcdef0123456789abcdef";

    private String parse(String ip, String token, String port) throws Exception {
        byte[] data = ("iMSITChat/1 " + token + " " + port).getBytes(StandardCharsets.US_ASCII);
        return LanDiscovery.parse(new DatagramPacket(data, data.length, InetAddress.getByName(ip),
                LanDiscovery.PORT), NONCE);
    }

    @Test public void acceptsOnlyPrivateSenderAndExpectedNonce() throws Exception {
        assertEquals("http://192.168.0.25:8080", parse("192.168.0.25", NONCE, "8080"));
        assertEquals("http://10.25.0.44:8090", parse("10.25.0.44", NONCE, "8090"));
        assertEquals("http://172.20.10.2", parse("172.20.10.2", NONCE, "80"));
        assertNull(parse("10.25.0.44", "wrong", "8080"));
        assertNull(parse("203.0.113.1", NONCE, "8080"));
        assertNull(parse("127.0.0.1", NONCE, "8080"));
        assertNull(parse("192.168.0.25", NONCE, "0"));
        assertNull(parse("192.168.0.25", NONCE, "65536"));
        assertNull(parse("192.168.0.25", NONCE, "8080/other"));
    }

    private KeyPair keys() throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("EC");
        generator.initialize(new ECGenParameterSpec("secp256r1"));
        return generator.generateKeyPair();
    }

    private String sign(KeyPair server, ServerAddress address) throws Exception {
        Signature signer = Signature.getInstance("SHA256withECDSA");
        signer.initSign(server.getPrivate());
        signer.update(("iMSITChat/1 " + NONCE + " " + address.origin).getBytes(StandardCharsets.US_ASCII));
        return Base64.getEncoder().encodeToString(server.getPublic().getEncoded()) + " "
                + Base64.getEncoder().encodeToString(signer.sign());
    }

    @Test public void recognizesSameServerOnWifiAndHotspot() throws Exception {
        ServerAddress home = new ServerAddress("http://192.168.0.25:8080");
        ServerAddress phone = new ServerAddress("http://10.25.0.44:8080");
        KeyPair server = keys();
        String proof = sign(server, home);
        String saved = LanDiscovery.checkProof(home, NONCE, proof).key;
        assertEquals(saved, LanDiscovery.checkProof(phone, NONCE, sign(server, phone)).key);
        assertNotEquals(saved, LanDiscovery.checkProof(phone, NONCE, sign(keys(), phone)).key);
        assertNull(LanDiscovery.checkProof(phone, NONCE, proof));
        assertNull(LanDiscovery.checkProof(home, "different", proof));
        assertNull(LanDiscovery.checkProof(home, NONCE, "wrong proof"));
    }

    @Test public void manualAddressesAreNotProbed() {
        assertTrue(new ServerAddress("http://10.25.0.44:8080").isLanIp());
        assertFalse(new ServerAddress("https://chat.example.org").isLanIp());
        assertFalse(new ServerAddress("http://laptop.local:8080").isLanIp());
        assertFalse(new ServerAddress("http://localhost:8080").isLanIp());
        assertFalse(new ServerAddress("http://127.0.0.1:8080").isLanIp());
    }
}
