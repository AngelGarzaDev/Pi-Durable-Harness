// Guarded localStorage reads (BH4): storage can throw (blocked cookies/site data, private
// mode quotas) and a saved value can be corrupt JSON from an older build. Neither may blank
// the app at module-eval time, so every import-time read goes through here.

/** @param {string} key @returns {string | null} */
export function tryLocalGet(key) {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

/**
 * Best-effort write: storage can be blocked or full (quota), and a throw here must never
 * abort the handler that triggered the write — the in-memory state has already changed
 * and still applies this session. Returns whether the value was persisted.
 * @param {string} key
 * @param {string} value
 * @returns {boolean}
 */
export function tryLocalSet(key, value) {
	try {
		localStorage.setItem(key, value);
		return true;
	} catch {
		return false;
	}
}

/**
 * Parses a saved "array of strings" into a Set. Anything else — missing value, corrupt JSON,
 * a non-array, non-string entries — yields just the valid strings (or an empty Set).
 * @param {string | null} raw @returns {Set<string>}
 */
export function parseStringSet(raw) {
	if (raw === null || raw === undefined) return new Set();
	try {
		const value = JSON.parse(raw);
		if (!Array.isArray(value)) return new Set();
		return new Set(value.filter((v) => typeof v === "string"));
	} catch {
		return new Set();
	}
}
