import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Scheduled and recurring agent events (PLAN SE1).
//
// Pi Durable 1.6.0 documents only durable one-shot sleeps (defineTask +
// runtime.sleepUntil); there is no cron/recurring primitive, no schedule
// store and no catch-up policy. This module is the host-side layer other
// harnesses (OpenClaw, Hermes, Mastra, DeepSeek harness) all put in the
// host process: persisted schedule rows + a tick that submits the prompt
// into a chat. All next-run maths here is pure and clock-injectable so it
// can be unit-tested with a fake clock.

// A schedule fires with one of these timings. v1 kinds: every / daily /
// weekly; full cron expressions are deferred (PLAN SE1).
export type ScheduleTiming =
	| { kind: "every"; everySeconds: number }
	| { kind: "daily"; time: string; timeZone: string }
	| { kind: "weekly"; time: string; timeZone: string; weekdays: number[] }; // weekdays: 1=Mon..7=Sun

export type ScheduleRecord = {
	id: string;
	title: string;
	chatId: string; // conversation id, as a string
	content: string; // prompt submitted on each fire
	timing: ScheduleTiming;
	paused: boolean;
	createdAt: number; // epoch ms; also the anchor for "every"
	nextRunAt: number; // epoch ms; next scheduled occurrence
	lastRunAt?: number;
	lastOutcome?: string; // "submitted" or "error: ..."
};

export const MIN_EVERY_SECONDS = 60;

// --- validation -----------------------------------------------------------

export function isValidTimeZone(tz: unknown): tz is string {
	if (typeof tz !== "string" || tz === "") return false;
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: tz });
		return true;
	} catch {
		return false;
	}
}

export function isValidTime(time: unknown): time is string {
	return typeof time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
}

// Returns an error message, or undefined when the timing is usable.
export function checkTiming(t: ScheduleTiming): string | undefined {
	if (t.kind === "every") {
		if (!Number.isInteger(t.everySeconds) || t.everySeconds < MIN_EVERY_SECONDS) return `Interval must be a whole number of seconds, at least ${MIN_EVERY_SECONDS}.`;
		return undefined;
	}
	if (!isValidTime(t.time)) return "Time must be HH:mm (00:00-23:59).";
	if (!isValidTimeZone(t.timeZone)) return "Time zone must be an IANA name like Europe/London or America/New_York.";
	if (t.kind === "weekly") {
		if (!Array.isArray(t.weekdays) || t.weekdays.length === 0) return "Pick at least one weekday.";
		const seen = new Set<number>();
		for (const d of t.weekdays) {
			if (!Number.isInteger(d) || d < 1 || d > 7) return "Weekdays must be 1 (Mon) to 7 (Sun).";
			if (seen.has(d)) return "Weekdays must not repeat.";
			seen.add(d);
		}
	}
	return undefined;
}

// --- zoned wall-clock helpers (no dependencies, Intl only) -----------------

type ZonedParts = { year: number; month: number; day: number; hour: number; minute: number };

function partsInZone(ms: number, timeZone: string): ZonedParts {
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone,
		year: "numeric",
		month: "numeric",
		day: "numeric",
		hour: "numeric",
		minute: "numeric",
		hourCycle: "h23",
	}).formatToParts(new Date(ms));
	const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
	return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute") };
}

// ISO weekday (1=Mon..7=Sun) of a local calendar date.
function isoWeekday(year: number, month: number, day: number): number {
	const utcDay = new Date(Date.UTC(year, month - 1, day)).getUTCDay(); // 0=Sun..6=Sat
	return ((utcDay + 6) % 7) + 1;
}

function addDays(year: number, month: number, day: number, n: number): { year: number; month: number; day: number } {
	const d = new Date(Date.UTC(year, month - 1, day + n));
	return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

// Epoch ms for a wall-clock time in a zone. Two-pass offset correction;
// nonexistent wall times (DST gap) resolve to a nearby valid instant.
function utcForLocal(timeZone: string, year: number, month: number, day: number, hour: number, minute: number): number {
	const wallAsUtc = Date.UTC(year, month - 1, day, hour, minute);
	let guess = wallAsUtc;
	for (let i = 0; i < 2; i++) {
		const p = partsInZone(guess, timeZone);
		const partsAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
		const diff = wallAsUtc - partsAsUtc;
		if (diff === 0) break;
		guess += diff;
	}
	return guess;
}

// --- next-run computation ---------------------------------------------------

// First occurrence strictly after afterMs.
export function nextRunAfter(timing: ScheduleTiming, createdAt: number, afterMs: number): number {
	if (timing.kind === "every") {
		const interval = timing.everySeconds * 1000;
		if (afterMs < createdAt) return createdAt + interval;
		return createdAt + (Math.floor((afterMs - createdAt) / interval) + 1) * interval;
	}
	const [hour, minute] = timing.time.split(":").map(Number);
	const start = partsInZone(afterMs, timing.timeZone);
	// Daily: today or tomorrow. Weekly: scan up to 8 days (a full week + margin).
	const maxScan = timing.kind === "daily" ? 2 : 9;
	for (let n = 0; n < maxScan; n++) {
		const date = addDays(start.year, start.month, start.day, n);
		if (timing.kind === "weekly" && !timing.weekdays.includes(isoWeekday(date.year, date.month, date.day))) continue;
		const candidate = utcForLocal(timing.timeZone, date.year, date.month, date.day, hour, minute);
		if (candidate > afterMs) return candidate;
	}
	// Unreachable for valid timings: daily always hits within 2 days, weekly within 8.
	throw new Error(`no next occurrence for ${timing.kind} timing`);
}

// Latest occurrence at or before nowMs, or undefined if none is due yet.
// This is the latest-only catch-up rule (PLAN SE1): downtime coalesces
// missed occurrences; the tick fires once for the most recent one.
export function latestDue(timing: ScheduleTiming, createdAt: number, nextRunAt: number, nowMs: number): number | undefined {
	if (nextRunAt > nowMs) return undefined;
	if (timing.kind === "every") {
		const interval = timing.everySeconds * 1000;
		const k = Math.floor((nowMs - createdAt) / interval);
		return k >= 1 ? createdAt + k * interval : undefined;
	}
	const [hour, minute] = timing.time.split(":").map(Number);
	const start = partsInZone(nowMs, timing.timeZone);
	const maxScan = timing.kind === "daily" ? 2 : 9;
	for (let n = 0; n < maxScan; n++) {
		const date = addDays(start.year, start.month, start.day, -n);
		if (timing.kind === "weekly" && !timing.weekdays.includes(isoWeekday(date.year, date.month, date.day))) continue;
		const candidate = utcForLocal(timing.timeZone, date.year, date.month, date.day, hour, minute);
		if (candidate <= nowMs) return candidate;
	}
	return undefined;
}

// The schedule rows fired by a tick at nowMs: one entry per schedule that
// is not paused and has a due occurrence, with the occurrence and its
// following next run. Pure, so the tick is a thin IO wrapper around it.
export type DueFire = { schedule: ScheduleRecord; occurrence: number; nextRunAt: number };

export function dueFires(records: ScheduleRecord[], nowMs: number): DueFire[] {
	const fires: DueFire[] = [];
	for (const r of records) {
		if (r.paused) continue;
		const occurrence = latestDue(r.timing, r.createdAt, r.nextRunAt, nowMs);
		if (occurrence === undefined) continue;
		fires.push({ schedule: r, occurrence, nextRunAt: nextRunAfter(r.timing, r.createdAt, occurrence) });
	}
	return fires;
}

// The requestId a fire submits with. Pi Durable returns the existing
// submission for a repeated requestId, so a tick that runs twice (or a
// restart between submit and persist) can never double-fire an occurrence.
export function fireRequestId(id: string, occurrence: number): string {
	return `sched-${id}-${occurrence}`;
}

// --- persistence --------------------------------------------------------------
// Schedules live in schedules.json in the data dir, same atomic-write pattern
// as settings.json (src/settings.ts). The chat DB itself stays in Pi Durable.

export function schedulesFile(dataDir: string): string {
	return join(dataDir, "schedules.json");
}

export function loadSchedules(dataDir: string): ScheduleRecord[] {
	try {
		const raw = JSON.parse(readFileSync(schedulesFile(dataDir), "utf8")) as unknown;
		if (!Array.isArray(raw)) return [];
		return raw.filter(
			(r): r is ScheduleRecord =>
				!!r && typeof r === "object" && typeof (r as ScheduleRecord).id === "string" && typeof (r as ScheduleRecord).chatId === "string" && typeof (r as ScheduleRecord).content === "string" && typeof (r as ScheduleRecord).nextRunAt === "number",
		);
	} catch {
		return [];
	}
}

export function saveSchedules(dataDir: string, records: ScheduleRecord[]): void {
	mkdirSync(dataDir, { recursive: true });
	const path = schedulesFile(dataDir);
	writeFileSync(`${path}.tmp`, JSON.stringify(records, null, 2));
	renameSync(`${path}.tmp`, path);
}

// Builds a new record, computing its first next run from nowMs.
export function makeSchedule(input: { id: string; title: string; chatId: string; content: string; timing: ScheduleTiming }, nowMs: number): ScheduleRecord {
	return {
		id: input.id,
		title: input.title,
		chatId: input.chatId,
		content: input.content,
		timing: input.timing,
		paused: false,
		createdAt: nowMs,
		nextRunAt: nextRunAfter(input.timing, nowMs, nowMs),
	};
}

export function newScheduleId(nowMs: number): string {
	return `s${nowMs.toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
}
