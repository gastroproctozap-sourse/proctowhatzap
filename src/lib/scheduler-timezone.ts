type SettingsResponse = Pick<Response, "ok" | "json">;

export const DEFAULT_SCHEDULER_TIMEZONE = "Asia/Jakarta";

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

export function isValidSchedulerTimezone(timezone: unknown): timezone is string {
    if (typeof timezone !== "string" || timezone.trim() === "") return false;

    try {
        new Intl.DateTimeFormat("en-US", { timeZone: timezone.trim() }).format();
        return true;
    } catch {
        return false;
    }
}

export function resolveSchedulerTimezone(timezone: unknown): string {
    if (timezone === undefined || timezone === null) {
        return DEFAULT_SCHEDULER_TIMEZONE;
    }
    if (!isValidSchedulerTimezone(timezone)) {
        throw new Error("System timezone is invalid");
    }
    return timezone.trim();
}

export async function fetchSchedulerTimezone(
    fetchSettings: () => Promise<SettingsResponse>,
): Promise<string> {
    const response = await fetchSettings();
    if (!response.ok) {
        throw new Error("System timezone settings request failed");
    }

    const payload: unknown = await response.json();
    if (!isRecord(payload) || payload.status !== true || !isRecord(payload.data)) {
        throw new Error("System timezone settings response is invalid");
    }

    const timezone = payload.data.timezone;
    if (typeof timezone !== "string" || timezone.trim() === "") {
        throw new Error("System timezone is missing");
    }
    if (!isValidSchedulerTimezone(timezone)) {
        throw new Error("System timezone is invalid");
    }

    return timezone.trim();
}
