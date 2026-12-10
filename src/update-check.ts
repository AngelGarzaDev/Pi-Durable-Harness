import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { compareSemver, parseSemver, type UpdateChannel, type UpdateManifest, type UpdateMode } from "./update-plan.js";

// AU4 notify surface: the app may *show* "update available X -> Y" in Settings.
// This module only ever reads a release manifest and caches the result in
// DATA_DIR. It never applies anything: applying is the host-side updater
// (scripts/update.sh, AU3; scheduled by AU5), and there is deliberately no
// apply path, endpoint, or model tool here (design D3/D4).

export const DEFAULT_UPDATE_POLL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_FETCH_TIMEOUT_MS = 10_000;
const RELEASES_REPO = "https://github.com/AngelGarzaDev/Pi-Durable-Harness";

export function parseUpdateMode(value: string | undefined): UpdateMode {
	const v = (value ?? "").trim();
	return v === "notify" || v === "auto" ? v : "off";
}

export function parseUpdateChannel(value: string | undefined): UpdateChannel {
	return (value ?? "").trim() === "main" ? "main" : "stable";
}

/** Where the manifest for a channel is published when UPDATE_MANIFEST_URL is not set. */
export function defaultManifestUrl(channel: UpdateChannel): string {
	return channel === "main"
		? `https://raw.githubusercontent.com/AngelGarzaDev/Pi-Durable-Harness/main/update-manifest.json`
		: `${RELEASES_REPO}/releases/latest/download/update-manifest.json`;
}

export interface UpdateStatus {
	mode: UpdateMode;
	channel: UpdateChannel;
	currentVersion: string;
	/** "off": checks disabled. "unknown": never checked successfully, or versions not comparable. */
	state: "off" | "unknown" | "current" | "available";
	/** Latest version seen in a valid manifest on this channel, or null if none yet. */
	availableVersion: string | null;
	releaseUrl: string | null;
	manualActionRequired: boolean;
	/** ISO time of the last *successful* check, or null. */
	checkedAt: string | null;
	/** Short error from the last failed attempt; the previous good status is kept. */
	lastError: string | null;
}

export interface UpdateCheckerOptions {
	mode: UpdateMode;
	channel: UpdateChannel;
	currentVersion: string;
	/** Stamped GIT_SHA; lets non-semver (main) builds compare by commit. */
	currentGitSha?: string;
	/** Empty/omitted = the channel default (see defaultManifestUrl). */
	manifestUrl?: string;
	/** Cache file path (DATA_DIR/update-check.json from the server). */
	cachePath: string;
	pollMs?: number;
	fetchFn?: typeof fetch;
	now?: () => Date;
	timeoutMs?: number;
}

interface LastGood {
	availableVersion: string;
	gitSha: string | null;
	releaseUrl: string | null;
	manualActionRequired: boolean;
	checkedAt: string;
}

function isToken(value: unknown): value is string {
	return typeof value === "string" && value.trim() !== "" && !/\s/.test(value.trim());
}

function httpUrl(value: unknown): string | null {
	return typeof value === "string" && /^https?:\/\/\S+$/.test(value.trim()) ? value.trim() : null;
}

function normSha(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const v = value.trim().toLowerCase();
	return /^[0-9a-f]{7,64}$/.test(v) ? v : null;
}

/** True when two shas name the same commit (full or unambiguous short form). */
function sameGitSha(a: string, b: string): boolean {
	if (a === b) return true;
	const min = Math.min(a.length, b.length);
	return min >= 7 && (a.startsWith(b) || b.startsWith(a));
}

function derivedReleaseUrl(version: string): string | null {
	const semver = parseSemver(version);
	if (!semver) return null;
	return `${RELEASES_REPO}/releases/tag/v${semver.join(".")}`;
}

export class UpdateChecker {
	readonly #mode: UpdateMode;
	readonly #channel: UpdateChannel;
	readonly #currentVersion: string;
	readonly #currentGitSha: string | null;
	readonly #manifestUrl: string;
	readonly #cachePath: string;
	readonly #pollMs: number;
	readonly #fetchFn: typeof fetch;
	readonly #now: () => Date;
	readonly #timeoutMs: number;
	#lastGood: LastGood | null = null;
	#lastError: string | null = null;
	#timer: ReturnType<typeof setInterval> | null = null;

	constructor(options: UpdateCheckerOptions) {
		this.#mode = options.mode;
		this.#channel = options.channel;
		this.#currentVersion = options.currentVersion;
		this.#currentGitSha = normSha(options.currentGitSha);
		this.#manifestUrl = options.manifestUrl?.trim() ? options.manifestUrl.trim() : defaultManifestUrl(options.channel);
		this.#cachePath = options.cachePath;
		this.#pollMs = options.pollMs && options.pollMs > 0 ? options.pollMs : DEFAULT_UPDATE_POLL_MS;
		this.#fetchFn = options.fetchFn ?? fetch;
		this.#now = options.now ?? (() => new Date());
		this.#timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_FETCH_TIMEOUT_MS;
		this.#lastGood = this.#loadCache();
	}

	getStatus(): UpdateStatus {
		const base = {
			mode: this.#mode,
			channel: this.#channel,
			currentVersion: this.#currentVersion,
			availableVersion: null as string | null,
			releaseUrl: null as string | null,
			manualActionRequired: false,
			checkedAt: null as string | null,
			lastError: this.#mode === "off" ? null : this.#lastError,
		};
		if (this.#mode === "off") return { ...base, state: "off" };
		if (!this.#lastGood) return { ...base, state: "unknown" };
		const current = parseSemver(this.#currentVersion);
		const candidate = parseSemver(this.#lastGood.availableVersion);
		// Semver when both sides have it; otherwise compare git SHAs. Preview
		// (main-<shortsha>) builds are never semver, so without the sha path the
		// main channel could never report "available" (live-test finding S6).
		let state: UpdateStatus["state"] = "unknown";
		if (current !== null && candidate !== null) {
			state = compareSemver(candidate, current) > 0 ? "available" : "current";
		} else if (this.#currentGitSha !== null && this.#lastGood.gitSha !== null) {
			state = sameGitSha(this.#currentGitSha, this.#lastGood.gitSha) ? "current" : "available";
		}
		return {
			...base,
			state,
			availableVersion: this.#lastGood.availableVersion,
			releaseUrl: this.#lastGood.releaseUrl,
			manualActionRequired: this.#lastGood.manualActionRequired,
			checkedAt: this.#lastGood.checkedAt,
		};
	}

	/** One poll attempt. Never throws: failures keep the last good status (fail-closed = show nothing new). */
	async refresh(): Promise<UpdateStatus> {
		if (this.#mode === "off") return this.getStatus();
		try {
			const controller = new AbortController();
			const timer = setTimeout(() => controller.abort(), this.#timeoutMs);
			let manifest: UpdateManifest;
			try {
				const res = await this.#fetchFn(this.#manifestUrl, { signal: controller.signal, headers: { accept: "application/json" } });
				if (res.ok === false) throw new Error(`manifest fetch failed: HTTP ${res.status}`);
				manifest = (await res.json()) as UpdateManifest;
			} finally {
				clearTimeout(timer);
			}
			this.#lastGood = this.#validate(manifest);
			this.#lastError = null;
			this.#persist();
		} catch (error) {
			this.#lastError = (error instanceof Error ? error.message : "update check failed").slice(0, 200);
		}
		return this.getStatus();
	}

	start(): void {
		if (this.#mode === "off" || this.#timer !== null) return;
		void this.refresh();
		this.#timer = setInterval(() => void this.refresh(), this.#pollMs);
		this.#timer.unref?.();
	}

	stop(): void {
		if (this.#timer !== null) clearInterval(this.#timer);
		this.#timer = null;
	}

	#validate(manifest: UpdateManifest): LastGood {
		if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) throw new Error("manifest is not an object");
		if (!isToken(manifest.version)) throw new Error("manifest has no usable version");
		if (manifest.channel !== this.#channel) throw new Error("manifest channel mismatch");
		const version = (manifest.version as string).trim();
		const mar = manifest.manualActionRequired;
		return {
			availableVersion: version,
			gitSha: normSha(manifest.gitSha),
			releaseUrl: httpUrl(manifest.releaseUrl) ?? derivedReleaseUrl(version),
			manualActionRequired: mar === true || (typeof mar === "string" && mar.trim() !== ""),
			checkedAt: this.#now().toISOString(),
		};
	}

	#loadCache(): LastGood | null {
		try {
			const parsed = JSON.parse(readFileSync(this.#cachePath, "utf8")) as Record<string, unknown>;
			if (!isToken(parsed.availableVersion) || typeof parsed.checkedAt !== "string") return null;
			return {
				availableVersion: (parsed.availableVersion as string).trim(),
				gitSha: normSha(parsed.gitSha),
				releaseUrl: httpUrl(parsed.releaseUrl),
				manualActionRequired:
					parsed.manualActionRequired === true ||
					(typeof parsed.manualActionRequired === "string" && parsed.manualActionRequired.trim() !== ""),
				checkedAt: parsed.checkedAt,
			};
		} catch {
			return null;
		}
	}

	#persist(): void {
		if (!this.#lastGood) return;
		try {
			mkdirSync(dirname(this.#cachePath), { recursive: true });
			const tmp = `${this.#cachePath}.tmp-${process.pid}`;
			writeFileSync(tmp, JSON.stringify(this.#lastGood) + "\n");
			renameSync(tmp, this.#cachePath);
		} catch {
			// The cache is an optimisation; a read-only DATA_DIR must not break the check.
		}
	}
}
