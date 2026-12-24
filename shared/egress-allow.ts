import { BlockList, isIP } from "node:net";

// The owner's deliberate LAN exception, shared by the app and the egress service so the GUI
// validates with the identical rules the filter enforces. Comma-separated ip/prefix entries.
// An invalid entry throws, so a mistyped range fails loudly instead of silently meaning
// something else.
export type AllowList = { v4: BlockList; v6: BlockList };
export function parseAllowCidrs(value: string | undefined): AllowList | undefined {
	if (!value || !value.trim()) return undefined;
	const allow: AllowList = { v4: new BlockList(), v6: new BlockList() };
	for (const raw of value.split(",")) {
		const entry = raw.trim();
		if (!entry) continue;
		const m = /^(.+)\/(\d{1,3})$/.exec(entry);
		const addr = m?.[1];
		const prefix = m ? Number(m[2]) : NaN;
		const family = addr ? isIP(addr) : 0;
		if (!m || !addr || family === 0 || !Number.isInteger(prefix) || prefix < 0 || prefix > (family === 4 ? 32 : 128)) {
			throw new Error("invalid EGRESS_ALLOW_CIDRS entry: " + entry);
		}
		allow[family === 4 ? "v4" : "v6"].addSubnet(addr, prefix, family === 4 ? "ipv4" : "ipv6");
	}
	return allow;
}
