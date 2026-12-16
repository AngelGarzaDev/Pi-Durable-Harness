// Scheduled and recurring agent events: next-run maths, catch-up, persistence.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	checkTiming,
	dueFires,
	fireRequestId,
	latestDue,
	loadSchedules,
	makeSchedule,
	nextRunAfter,
	saveSchedules,
	type ScheduleRecord,
	type ScheduleTiming,
} from "../src/chats/schedule.ts";

const EVERY_HOUR: ScheduleTiming = { kind: "every", everySeconds: 3600 };
const DAILY_9AM_LONDON: ScheduleTiming = { kind: "daily", time: "09:00", timeZone: "Europe/London" };

test("every: occurrences are anchor-aligned, first is one interval after creation", () => {
	const created = Date.UTC(2026, 0, 1, 0, 0, 0);
	assert.equal(nextRunAfter(EVERY_HOUR, created, created), created + 3600_000);
	assert.equal(nextRunAfter(EVERY_HOUR, created, created + 3600_000), created + 2 * 3600_000);
	assert.equal(nextRunAfter(EVERY_HOUR, created, created + 3600_000 + 1), created + 2 * 3600_000);
	// Before creation: still the first occurrence.
	assert.equal(nextRunAfter(EVERY_HOUR, created, created - 1000), created + 3600_000);
});

test("daily: next 09:00 Europe/London, across the BST boundary", () => {
	// 2026-03-28 12:00 UTC is GMT (before BST starts 2026-03-29 01:00).
	// Next 09:00 London (BST, UTC+1) is 2026-03-29 08:00 UTC.
	const after = Date.UTC(2026, 2, 28, 12, 0, 0);
	assert.equal(nextRunAfter(DAILY_9AM_LONDON, 0, after), Date.UTC(2026, 2, 29, 8, 0, 0));
	// After that fire, the next is the following day, still 08:00 UTC.
	assert.equal(nextRunAfter(DAILY_9AM_LONDON, 0, Date.UTC(2026, 2, 29, 8, 0, 0)), Date.UTC(2026, 2, 30, 8, 0, 0));
	// In winter the same wall time is 09:00 UTC.
	assert.equal(nextRunAfter(DAILY_9AM_LONDON, 0, Date.UTC(2026, 0, 15, 10, 0, 0)), Date.UTC(2026, 0, 16, 9, 0, 0));
});

test("weekly: next matching weekday at the wall time", () => {
	// Mon/Wed/Fri 09:00 UTC. 2026-01-05 is a Monday.
	const timing: ScheduleTiming = { kind: "weekly", time: "09:00", timeZone: "UTC", weekdays: [1, 3, 5] };
	assert.equal(new Date(Date.UTC(2026, 0, 5)).getUTCDay(), 1);
	assert.equal(nextRunAfter(timing, 0, Date.UTC(2026, 0, 5, 9, 0, 0)), Date.UTC(2026, 0, 7, 9, 0, 0)); // Mon 09:00 -> Wed
	assert.equal(nextRunAfter(timing, 0, Date.UTC(2026, 0, 7, 9, 0, 0)), Date.UTC(2026, 0, 9, 9, 0, 0)); // Wed -> Fri
	assert.equal(nextRunAfter(timing, 0, Date.UTC(2026, 0, 9, 9, 0, 0)), Date.UTC(2026, 0, 12, 9, 0, 0)); // Fri -> next Mon
});

test("latestDue: nothing due before nextRunAt", () => {
	const created = Date.UTC(2026, 0, 1, 0, 0, 0);
	assert.equal(latestDue(EVERY_HOUR, created, created + 3600_000, created + 1000), undefined);
});

test("latestDue: downtime coalesces to the single latest missed occurrence", () => {
	const created = Date.UTC(2026, 0, 1, 0, 0, 0);
	// 5.5 hours later: occurrences at +1..+5h were missed; only +5h fires.
	assert.equal(latestDue(EVERY_HOUR, created, created + 3600_000, created + 5.5 * 3600_000), created + 5 * 3600_000);
	// Daily: 3 days of downtime, only yesterday's 09:00 fires.
	const next = Date.UTC(2026, 0, 2, 9, 0, 0);
	assert.equal(latestDue(DAILY_9AM_LONDON, 0, next, Date.UTC(2026, 0, 4, 12, 0, 0)), Date.UTC(2026, 0, 4, 9, 0, 0));
});

test("dueFires: paused and not-yet-due schedules are skipped, next run advances past the occurrence", () => {
	const created = Date.UTC(2026, 0, 1, 0, 0, 0);
	const base = makeSchedule({ id: "a", title: "t", chatId: "1", content: "hi", timing: EVERY_HOUR }, created);
	const paused: ScheduleRecord = { ...base, id: "b", paused: true, nextRunAt: created + 3600_000 };
	const future: ScheduleRecord = { ...base, id: "c", nextRunAt: created + 10 * 3600_000 };
	const fires = dueFires([base, paused, future], created + 2.5 * 3600_000);
	assert.equal(fires.length, 1);
	assert.equal(fires[0].schedule.id, "a");
	assert.equal(fires[0].occurrence, created + 2 * 3600_000);
	assert.equal(fires[0].nextRunAt, created + 3 * 3600_000);
});

test("fireRequestId is stable per occurrence and unique across occurrences", () => {
	assert.equal(fireRequestId("s1", 123), "sched-s1-123");
	assert.notEqual(fireRequestId("s1", 123), fireRequestId("s1", 124));
});

test("checkTiming rejects bad intervals, times, zones and weekdays", () => {
	assert.match(checkTiming({ kind: "every", everySeconds: 30 }) ?? "", /at least 60/);
	assert.match(checkTiming({ kind: "daily", time: "9am", timeZone: "Europe/London" }) ?? "", /HH:mm/);
	assert.match(checkTiming({ kind: "daily", time: "09:00", timeZone: "Mars/Olympus" }) ?? "", /IANA/);
	assert.match(checkTiming({ kind: "weekly", time: "09:00", timeZone: "UTC", weekdays: [] }) ?? "", /weekday/);
	assert.match(checkTiming({ kind: "weekly", time: "09:00", timeZone: "UTC", weekdays: [1, 1] }) ?? "", /repeat/);
	assert.equal(checkTiming(EVERY_HOUR), undefined);
	assert.equal(checkTiming(DAILY_9AM_LONDON), undefined);
	assert.equal(checkTiming({ kind: "weekly", time: "09:00", timeZone: "UTC", weekdays: [1, 3, 5] }), undefined);
});

test("persistence: schedules survive a save/load round trip (restart)", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-schedules-"));
	const now = Date.UTC(2026, 0, 1, 0, 0, 0);
	const rec = makeSchedule({ id: "x1", title: "Hourly check", chatId: "7", content: "Check the inbox", timing: EVERY_HOUR }, now);
	saveSchedules(dir, [rec]);
	const loaded = loadSchedules(dir);
	assert.deepEqual(loaded, [rec]);
	// The reloaded row still computes the same next run after a "restart".
	assert.equal(loaded[0].nextRunAt, now + 3600_000);
	assert.deepEqual(loadSchedules(join(dir, "missing")), []);
});
