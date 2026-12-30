import { describe, expect, it } from "vitest";
import { describeCron } from "./cronText";

describe("describeCron", () => {
  const cases: ReadonlyArray<readonly [cron: string, text: string]> = [
    ["0 9 * * *", "Daily 09:00"],
    ["@daily", "Daily 00:00"],
    ["0 9 * * 1-5", "Weekdays 09:00"],
    ["0 9 * * mon-fri", "Weekdays 09:00"],
    ["0 10 * * 0,6", "Weekends 10:00"],
    ["0 10 * * 6,7", "Weekends 10:00"],
    ["30 8 * * 1,4", "Mon, Thu 08:30"],
    ["0 9 * * 1", "Mon 09:00"],
    // Written Sunday first in cron, but it is one run of days, not a list.
    ["0 22 * * 0-4", "Sun to Thu 22:00"],
    // A run that wraps the week still reads as one.
    ["0 22 * * 5,6,0", "Fri to Sun 22:00"],
    ["0 9 * * 0-6", "Daily 09:00"],
    ["0 9,17 * * *", "Daily 09:00, 17:00"],
    ["0 9 1 * *", "1st of the month 09:00"],
    ["0 9 1,15 * *", "1st, 15th of the month 09:00"],
    ["0 9 22-24 * *", "22nd to 24th of the month 09:00"],
    ["0 9 25-31 12 *", "25 to 31 Dec 09:00"],
    ["0 9 1-3 1 *", "1 to 3 Jan 09:00"],
    ["0 0 1 1 *", "1 Jan 00:00"],
    ["0 9 * 12 *", "Daily 09:00 in Dec"],
    ["0 9 * 1-3 1-5", "Weekdays 09:00 in Jan to Mar"],
    // Vixie's rule: either day field is enough.
    ["0 9 1 * 1", "1st or Mon 09:00"],
    ["* * * * *", "Every minute"],
    ["*/30 * * * *", "Every 30 min"],
    ["0 * * * *", "Hourly"],
    ["@hourly", "Hourly"],
    ["5 * * * *", "Hourly at :05"],
    ["5,35 * * * *", "Hourly at :05, :35"],
    ["0 */2 * * *", "Every 2 hours"],
    ["15 */6 * * *", "Every 6 hours at :15"],
    ["*/15 9-17 * * 1-5", "Weekdays every 15 min, 09:00 to 17:45"],
    ["0 9-17 * * 1-5", "Weekdays hourly, 09:00 to 17:00"],
  ];

  it.each(cases)("%s reads as %s", (cron, text) => {
    expect(describeCron(cron)).toBe(text);
  });

  it("gives the expression back when no phrase says it", () => {
    // Better the cron itself than a sentence that leaves half of it out.
    expect(describeCron("3,17,41 2,5,11,19 * * *")).toBe("3,17,41 2,5,11,19 * * *");
    expect(describeCron(" not a cron ")).toBe("not a cron");
  });
});
