// Client-address derivation for the login/reauth rate limits (post-merge review #5).
//
// TRUST_PROXY=1 alone is NOT enough to believe X-Forwarded-For: anyone who can reach the app
// directly (its published port sits next to the TLS terminator) could send a fresh spoofed
// X-Forwarded-For per attempt and get a fresh rate-limit bucket each time. The forwarded header
// is therefore honored only when BOTH are true: the operator opted in with TRUST_PROXY=1 AND the
// immediate socket peer is one of the configured TRUSTED_PROXY_IPS (in the bundled https profile
// that is Caddy's pinned edge-network address, 172.31.254.10 in compose.yaml). Otherwise the
// socket peer address itself is the bucket key.

const IPV4_MAPPED_PREFIX = "::ffff:";

export function normalizeIp(ip: string): string {
	return ip.startsWith(IPV4_MAPPED_PREFIX) ? ip.slice(IPV4_MAPPED_PREFIX.length) : ip;
}

const FORWARDED_OK = /^[0-9a-fA-F:.]+$/;

export function clientIp(
	peer: string | undefined,
	xForwardedFor: string | string[] | undefined,
	trustProxy: boolean,
	trustedProxyIps: readonly string[],
): string {
	const peerIp = normalizeIp(peer ?? "unknown");
	if (trustProxy && trustedProxyIps.includes(peerIp)) {
		const first = (Array.isArray(xForwardedFor) ? xForwardedFor[0] : xForwardedFor)?.split(",")[0]?.trim();
		if (first && FORWARDED_OK.test(first)) return normalizeIp(first);
	}
	return peerIp;
}
