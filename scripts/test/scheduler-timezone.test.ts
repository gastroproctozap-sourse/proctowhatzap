import assert from "node:assert/strict";
import test from "node:test";
import {
    DEFAULT_SCHEDULER_TIMEZONE,
    fetchSchedulerTimezone,
    isValidSchedulerTimezone,
    resolveSchedulerTimezone,
} from "../../src/lib/scheduler-timezone";

function response(body: unknown, ok = true) {
    return {
        ok,
        json: async () => body,
    };
}

test("accepts a timezone explicitly returned by the settings endpoint", async () => {
    const timezone = await fetchSchedulerTimezone(async () =>
        response({ status: true, data: { timezone: "America/Sao_Paulo" } }),
    );

    assert.equal(timezone, "America/Sao_Paulo");
});

test("accepts the server fallback only when the endpoint explicitly returns it", async () => {
    const timezone = await fetchSchedulerTimezone(async () =>
        response({ status: true, data: { timezone: "Asia/Jakarta" } }),
    );

    assert.equal(timezone, "Asia/Jakarta");
    await assert.rejects(
        fetchSchedulerTimezone(async () => response({ status: true, data: {} })),
        /timezone is missing/,
    );
});

test("rejects unsuccessful settings responses", async () => {
    await assert.rejects(
        fetchSchedulerTimezone(async () => response({ status: false }, false)),
        /request failed/,
    );
});

test("rejects invalid timezone names instead of silently falling back", async () => {
    await assert.rejects(
        fetchSchedulerTimezone(async () =>
            response({ status: true, data: { timezone: "Not/A_Timezone" } }),
        ),
        /timezone is invalid/,
    );
});

test("propagates settings endpoint transport failures for the page to show retry state", async () => {
    await assert.rejects(
        fetchSchedulerTimezone(async () => {
            throw new Error("offline");
        }),
        /offline/,
    );
});

test("server fallback applies only when the configured timezone is absent", () => {
    assert.equal(resolveSchedulerTimezone(undefined), DEFAULT_SCHEDULER_TIMEZONE);
    assert.equal(resolveSchedulerTimezone(null), DEFAULT_SCHEDULER_TIMEZONE);
});

test("invalid configured timezones fail closed instead of using the default", () => {
    assert.equal(isValidSchedulerTimezone("America/Sao_Paulo"), true);
    assert.equal(isValidSchedulerTimezone("Not/A_Timezone"), false);
    assert.throws(() => resolveSchedulerTimezone("Not/A_Timezone"), /timezone is invalid/);
    assert.throws(() => resolveSchedulerTimezone(""), /timezone is invalid/);
});
