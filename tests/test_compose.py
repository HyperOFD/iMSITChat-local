"""Run from the repository root with python -m unittest discover -s tests."""

import json
import os
import subprocess
import unittest
from ipaddress import ip_address, ip_network


def config(*overlays, **variables):
    env = os.environ.copy()
    env.pop("TRUSTED_PROXY_CIDRS", None)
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
