// Is this IP address a public one, or a special range that must never be reached by agent traffic?
// Shared by the browser navigation guard (runner/browser.ts) and the egress proxy (runner/egress.ts) so
// the two checks cannot drift apart (simplification report Phase 0: the BUG-02 ranges were added to the
// browser only, and the proxy still treated 6to4/Teredo as public). Pure function, no I/O.
import { isIP } from "node:net";

// Expand an IPv6 address to its 8 groups, or undefined if it cannot be parsed.
function expandIpv6(ip: string): number[] | undefined {
	let text = ip.toLowerCase();
	// Embedded IPv4 tail (e.g. ::ffff:192.0.2.1): fold it into two groups.
	const v4 = text.match(/^(.*:)(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
	if (v4) {
		const octets = v4[2]!.split(".").map(Number);
		if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return undefined;
		const hi = ((octets[0]! << 8) | octets[1]!).toString(16);
		const lo = ((octets[2]! << 8) | octets[3]!).toString(16);
		text = `${v4[1]}${hi}:${lo}`;
	}
	const halves = text.split("::");
	if (halves.length > 2) return undefined;
	const parseHalf = (h: string): number[] | undefined => {
		if (h === "") return [];
		const groups: number[] = [];
		for (const part of h.split(":")) {
			if (!/^[0-9a-f]{1,4}$/.test(part)) return undefined;
			groups.push(parseInt(part, 16));
		}
		return groups;
	};
	let groups: number[];
	if (halves.length === 2) {
		const left = parseHalf(halves[0]!);
		const right = parseHalf(halves[1]!);
		if (!left || !right) return undefined;
		const missing = 8 - left.length - right.length;
		if (missing < 1) return undefined;
		groups = [...left, ...new Array<number>(missing).fill(0), ...right];
	} else {
		const all = parseHalf(text);
		if (!all || all.length !== 8) return undefined;
		groups = all;
	}
	return groups.length === 8 ? groups : undefined;
}

// Is this IP address a public one (not loopback, private, link-local, CGNAT, reserved or multicast)?
export function isPublicIp(ip: string): boolean {
	if (!isIP(ip)) return false;
	if (ip.includes(":")) {
		// IPv6: only the global unicast range 2000::/3 is public here, minus the special registries inside it:
		// documentation 2001:db8::/32, Teredo 2001::/32, benchmarking 2001:2::/48, ORCHID 2001:10::/28 and
		// 2001:20::/28. 6to4 2002::/16 is public only when the IPv4 address embedded in groups 1-2 is public
		// (2002:0a00:0001:: embeds 10.0.0.1, a private address).
		const g = expandIpv6(ip);
		if (!g) return false;
		if ((g[0]! & 0xe000) !== 0x2000) return false;
		if (g[0] === 0x2001 && g[1] === 0x0db8) return false;
		if (g[0] === 0x2001 && g[1] === 0) return false;
		if (g[0] === 0x2001 && g[1] === 0x0002) return false;
		if (g[0] === 0x2001 && ((g[1]! >= 0x10 && g[1]! <= 0x1f) || (g[1]! >= 0x20 && g[1]! <= 0x2f))) return false;
		if (g[0] === 0x2002) {
			const embedded = `${(g[1]! >> 8) & 0xff}.${g[1]! & 0xff}.${(g[2]! >> 8) & 0xff}.${g[2]! & 0xff}`;
			return isPublicIp(embedded);
		}
		return true;
	}
	const parts = ip.split(".").map((p) => Number(p));
	if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
	const [a, b, c] = parts as [number, number, number, number];
	if (a === 10 || a === 127 || a === 0) return false;
	if (a === 172 && b >= 16 && b <= 31) return false;
	if (a === 192 && b === 168) return false;
	if (a === 169 && b === 254) return false; // link-local
	if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT
	if (a === 192 && b === 0) return false; // IETF reserved
	if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
	if (a === 192 && b === 0 && c === 2) return false; // documentation TEST-NET-1
	if (a === 198 && b === 51 && c === 100) return false; // documentation TEST-NET-2
	if (a === 203 && b === 0 && c === 113) return false; // documentation TEST-NET-3
	if (a === 192 && b === 88 && c === 99) return false; // 6to4 relay (deprecated, reserved)
	if (a >= 224) return false; // multicast + reserved
	if (a === 240) return false;
	return true;
}
