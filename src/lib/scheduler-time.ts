import cronParser from "cron-parser";

export function getNextCronOccurrence(
    cronExpression: string,
    timezone: string,
    currentDate: Date = new Date(),
): Date {
    return cronParser.parse(cronExpression, { tz: timezone, currentDate }).next().toDate();
}
