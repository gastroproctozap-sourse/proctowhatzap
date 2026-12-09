import assert from "node:assert/strict";
import test from "node:test";
import { getNextCronOccurrence } from "../../src/lib/scheduler-time";

test("first occurrence follows the selected weekday instead of defaulting to today", () => {
    const occurrence = getNextCronOccurrence(
        "30 14 * * 4",
        "America/Sao_Paulo",
        new Date("2026-11-10T12:00:00.000Z"),
    );

    assert.equal(occurrence.toISOString(), "2026-11-12T17:30:00.000Z");
});

test("a selected day runs today only when its configured local time is still future", () => {
    const beforeTime = getNextCronOccurrence(
        "30 14 * * 2",
        "America/Sao_Paulo",
        new Date("2026-11-10T12:00:00.000Z"),
    );
    const afterTime = getNextCronOccurrence(
        "30 14 * * 2",
        "America/Sao_Paulo",
        new Date("2026-11-10T18:00:00.000Z"),
    );

    assert.equal(beforeTime.toISOString(), "2026-11-10T17:30:00.000Z");
    assert.equal(afterTime.toISOString(), "2026-11-17T17:30:00.000Z");
});

test("the same cron expression resolves against the configured timezone", () => {
    const now = new Date("2026-11-10T12:00:00.000Z");

    const saoPaulo = getNextCronOccurrence("30 14 * * *", "America/Sao_Paulo", now);
    const newYork = getNextCronOccurrence("30 14 * * *", "America/New_York", now);
    const jakarta = getNextCronOccurrence("30 14 * * *", "Asia/Jakarta", now);

    assert.equal(saoPaulo.toISOString(), "2026-11-10T17:30:00.000Z");
    assert.equal(newYork.toISOString(), "2026-11-10T19:30:00.000Z");
    assert.equal(jakarta.toISOString(), "2026-11-11T07:30:00.000Z");
});

test("a daily local recurrence keeps its wall-clock time across a DST transition", () => {
    const occurrence = getNextCronOccurrence(
        "0 9 * * *",
        "America/New_York",
        new Date("2026-03-07T14:00:00.000Z"),
    );

    assert.equal(occurrence.toISOString(), "2026-03-08T13:00:00.000Z");
});

test("a cron occurrence equal to the current time is treated as no longer future", () => {
    const occurrence = getNextCronOccurrence(
        "0 14 * * 2",
        "America/Sao_Paulo",
        new Date("2026-11-10T17:00:00.000Z"),
    );

    assert.equal(occurrence.toISOString(), "2026-11-17T17:00:00.000Z");
});

test("a delayed send skips recurrence times that elapsed while dispatch was in progress", () => {
    const firstOccurrence = getNextCronOccurrence(
        "*/5 * * * *",
        "UTC",
        new Date("2026-11-10T12:04:00.000Z"),
    );
    const sendCompletedAt = new Date("2026-11-10T12:17:30.000Z");
    const nextOccurrence = getNextCronOccurrence("*/5 * * * *", "UTC", sendCompletedAt);

    assert.equal(firstOccurrence.toISOString(), "2026-11-10T12:05:00.000Z");
    assert.equal(nextOccurrence.toISOString(), "2026-11-10T12:20:00.000Z");
    assert.ok(nextOccurrence > sendCompletedAt);
});
