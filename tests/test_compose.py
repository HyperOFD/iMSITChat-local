"""Run from the repository root with python -m unittest discover -s tests."""

import json
import os
import subprocess
import unittest
from ipaddress import ip_address, ip_network


def config(*overlays, **variables):
    env = os.environ.copy()
    for key in ("TRUSTED_PROXY_CIDRS", "ALLOWED_ORIGINS", "CHAT_PORT", "QA_PORT", "CHAT_LAN_HOST"):
        env.pop(key, None)
    env.update(variables)
    args = ["docker", "compose", "--env-file", os.devnull, "-f", "compose.yaml"]
    for overlay in overlays:
        args.extend(["-f", overlay])
    return json.loads(
        subprocess.check_output([*args, "config", "--format", "json"], env=env)
    )


class ProxyConfigTest(unittest.TestCase):
    def test_only_nginx_is_trusted_in_each_project(self):
        networks = []
        for overlays in ([], ["compose.e2e.yaml"], ["compose.android.yaml"]):
            result = config(*overlays)
            services = result["services"]
            nginx = ip_address(
                services["frontend"]["networks"]["proxy"]["ipv4_address"]
            )
            trusted = services["backend"]["environment"]["TRUSTED_PROXY_CIDRS"]
            self.assertEqual(ip_network(trusted), ip_network(nginx))
            self.assertIn("proxy", services["backend"]["networks"])
            subnet = ip_network(
                result["networks"]["proxy"]["ipam"]["config"][0]["subnet"]
            )
            self.assertIn(nginx, subnet)
            networks.append(subnet)
        self.assertFalse(networks[0].overlaps(networks[1]))
        self.assertEqual(networks[0], networks[2])

    def test_explicit_and_empty_trust(self):
        for overlays in ([], ["compose.e2e.yaml"]):
            for value in ("192.0.2.0/28,2001:db8::/64", ""):
                result = config(*overlays, TRUSTED_PROXY_CIDRS=value)
                trust = result["services"]["backend"]["environment"][
                    "TRUSTED_PROXY_CIDRS"
                ]
                self.assertEqual(trust, value)

    def test_default_origins_allow_emulator(self):
        origins = config()["services"]["backend"]["environment"]["ALLOWED_ORIGINS"]
        self.assertEqual(
            set(origins.split(",")),
            {
                "http://localhost:8080",
                "http://127.0.0.1:8080",
                "http://10.0.2.2:8080",
            },
        )

    def test_origins_follow_published_port(self):
        local = {"localhost", "127.0.0.1", "10.0.2.2"}
        for overlays, port, hosts in [
            ([], 8090, local),
            (["compose.android.yaml"], 8090, local),
            (["compose.e2e.yaml"], 18090, {"127.0.0.1", "10.0.2.2"}),
        ]:
            with self.subTest(overlays=overlays):
                services = config(*overlays, CHAT_PORT="8090", QA_PORT="18090")["services"]
                published = {int(p["published"]) for p in services["frontend"]["ports"]}
                self.assertEqual(published, {port})
                origins = services["backend"]["environment"]["ALLOWED_ORIGINS"]
                self.assertEqual(
                    set(origins.split(",")), {f"http://{h}:{port}" for h in hosts}
                )

    def test_only_wifi_publishes_all_ipv4_interfaces(self):
        for overlays in ([], ["compose.e2e.yaml"], ["compose.android.yaml"]):
            with self.subTest(overlays=overlays):
                services = config(
                    *overlays, CHAT_PORT="8090", CHAT_LAN_HOST="laptop.local"
                )["services"]
                ports = services["frontend"]["ports"]
                env = services["backend"]["environment"]
                self.assertEqual(len(ports), 1)
                self.assertNotIn("ports", services["db"])
                if overlays == ["compose.android.yaml"]:
                    datagrams = services["backend"]["ports"]
                    self.assertEqual(len(datagrams), 1)
                    self.assertEqual(datagrams[0]["protocol"], "udp")
                    self.assertEqual(datagrams[0]["target"], 45871)
                    self.assertEqual(datagrams[0]["published"], "45871")
                    self.assertIn("LAN_DISCOVERY_DIR", env)
                    self.assertIn(env["LAN_DISCOVERY_DIR"], {
                        v["target"] for v in services["backend"]["volumes"]
                        if v["source"] == "lan_identity"
                    })
                    self.assertEqual(ports[0]["host_ip"], "0.0.0.0")
                    self.assertEqual(env["LAN_PORT"], ports[0]["published"])
                    self.assertEqual(env["LAN_HOST"], "laptop.local")
                else:
                    self.assertNotIn("ports", services["backend"])
                    self.assertNotIn("LAN_DISCOVERY_DIR", env)
                    self.assertEqual(ports[0]["host_ip"], "127.0.0.1")
                    self.assertNotIn("LAN_PORT", env)
                    self.assertNotIn("LAN_HOST", env)

    def test_explicit_origins_replace_defaults(self):
        custom = "https://chat.example.org"
        backend = config(ALLOWED_ORIGINS=custom)["services"]["backend"]
        self.assertEqual(backend["environment"]["ALLOWED_ORIGINS"], custom)

    def test_only_backend_mounts_media(self):
        for overlays in ([], ["compose.e2e.yaml"], ["compose.android.yaml"]):
            result = config(*overlays)
            self.assertIn("media", result["volumes"])
            backend = result["services"]["backend"]
            self.assertEqual(
                [(name, mount["target"]) for name, service in result["services"].items()
                 for mount in service.get("volumes", []) if mount["source"] == "media"],
                [("backend", backend["environment"]["MEDIA_DIR"])]
            )
