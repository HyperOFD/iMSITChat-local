"""Run from the repository root with python -m unittest discover -s tests."""

import json
import os
import subprocess
import unittest
from ipaddress import ip_address, ip_network


def config(*overlays, **variables):
    env = os.environ.copy()
    for key in ("TRUSTED_PROXY_CIDRS", "ALLOWED_ORIGINS", "CHAT_PORT", "QA_PORT"):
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
            result = config(*overlays, ANDROID_LAN_IP="192.0.2.1")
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
        lan = "192.168.1.25"
        local = {"localhost", "127.0.0.1", "10.0.2.2"}
        for overlays, port, hosts in [
            ([], 8090, local),
            (["compose.android.yaml"], 8090, local | {lan}),
            (["compose.e2e.yaml"], 18090, {"127.0.0.1", "10.0.2.2"}),
        ]:
            with self.subTest(overlays=overlays):
                services = config(
                    *overlays, CHAT_PORT="8090", QA_PORT="18090", ANDROID_LAN_IP=lan
                )["services"]
                published = {int(p["published"]) for p in services["frontend"]["ports"]}
                self.assertEqual(published, {port})
                origins = services["backend"]["environment"]["ALLOWED_ORIGINS"]
                self.assertEqual(
                    set(origins.split(",")), {f"http://{h}:{port}" for h in hosts}
                )

    def test_explicit_origins_replace_defaults(self):
        custom = "https://chat.example.org"
        backend = config(ALLOWED_ORIGINS=custom)["services"]["backend"]
        self.assertEqual(backend["environment"]["ALLOWED_ORIGINS"], custom)
