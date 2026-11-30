from collections import deque
from ipaddress import ip_address
from time import monotonic

from .config import TRUSTED_PROXY_CIDRS


def client_ip(connection):
    peer = connection.client.host if connection.client else "local"
    forwarded = connection.headers.get("x-real-ip")
    if forwarded:
        try:
            address = ip_address(peer)
            if any(address in network for network in TRUSTED_PROXY_CIDRS):
                return str(ip_address(forwarded))
        except ValueError:
            pass
    return peer


class SlidingWindow:
    def __init__(self):
        self.buckets = {}
        self.cleanup_at = 0.0

    def allow(self, key, limit):
        now = monotonic()
        if now >= self.cleanup_at:
            self.buckets = {k: v for k, v in self.buckets.items() if v and v[-1] > now - 60}
            self.cleanup_at = now + 60
        times = self.buckets.setdefault(key, deque())
        while times and times[0] <= now - 60:
            times.popleft()
        if len(times) >= limit:
            return False
        times.append(now)
        return True
