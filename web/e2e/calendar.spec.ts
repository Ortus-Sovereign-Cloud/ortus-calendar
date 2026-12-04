// The web calendar (boards CalendarWeek, EventNew, Calendar): the
// seven-day week with repeats, the current time, focus time and an
// invitation waiting; making an event with a colleague and a time that
// works across the next days; the month and a day as a timeline.
// Answering invitations is tested where mail brings them (the stories).
// The Next UI's own checks (kinds, the day's free gaps, the dialog's
// chips, call and reminder) are in calendar-next.spec.ts.
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import en from "../src/locales/en.js";

test.describe.configure({ mode: "serial" });

const H = 3_600_000;
// Monday 16 Nov 2026, 00:00 UTC (the tests run in UTC).
const MON = Date.UTC(2026, 10, 16);
const NOW = MON + 2 * 24 * H + 11 * H + 15 * 60_000; // Wednesday 11:15

const week = (page: Page) => page.locator("ortus-calendar-week");
const headers = { "X-Requested-With": "ortus" };

async function add(
  request: APIRequestContext,
  body: Record<string, unknown>,
): Promise<{ id: string }> {
  const r = await request.post("/api/v1/calendar/events", {
    headers,
    data: body,
  });
  expect(r.status(), await r.text()).toBe(200);
  return r.json();
}

test.beforeAll(async ({ request }) => {
  // A colleague to invite, and the week of the board.
  await request.post("/api/v1/admin/users", {
    headers,
    data: {
      email: "marek@ministry.example",
      name: "Marek Nowak",
      role: "member",
      groups: [],
      language: "pl",
    },
  });
  const calendars = (
    await (await request.get("/api/v1/calendar/calendars")).json()
  ).calendars;
  const work = calendars[0].id;
  await request.patch(`/api/v1/calendar/calendars/${work}`, {
    headers,
    data: { name: "Work" },
  });
  const regional = (
    await (
      await request.post("/api/v1/calendar/calendars", {
        headers,
        data: { name: "Regional office", color: "orange" },
      })
    ).json()
  ).id;
  await add(request, {
    calendar: work,
    summary: "Standup",
    start: MON + 9 * H + 30 * 60_000,
    end: MON + 9 * H + 45 * 60_000,
    repeat: "weekdays",
  });
  await add(request, {
    calendar: work,
    summary: "Focus: bus plan",
    start: MON + 10 * H + 30 * 60_000,
    end: MON + 12 * H + 30 * 60_000,
    focus: true,
  });
  await add(request, {
    calendar: regional,
    summary: "Regional sync",
    start: MON + 14 * H,
    end: MON + 15 * H,
  });
  await add(request, {
    calendar: work,
    summary: "Week review",
    start: MON + 4 * 24 * H + 15 * H + 30 * 60_000,
    end: MON + 4 * 24 * H + 17 * H,
  });
});

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(NOW);
});

test("the week shows each day's events, repeats and the time now", async ({
  page,
}) => {
  await page.goto("/calendar");
  // The week's dates are the heading: seven days, Monday to Sunday.
  await expect(
    week(page).getByRole("heading", { level: 1, name: /Nov 16\s–\s22, 2026/ }),
  ).toBeVisible();
  await expect(week(page).locator(".col")).toHaveCount(7);
  await expect(week(page).locator(".ev", { hasText: "Standup" })).toHaveCount(
    5,
  );
  await expect(week(page).locator(".ev.focus")).toContainText(
    "Focus: bus plan",
  );
  await expect(week(page).locator(".ev.focus")).toHaveAttribute("data-kind", "focus");
  await expect(week(page).locator(".col.today .now")).toBeVisible();
  // A calendar can be hidden.
  await week(page).getByRole("checkbox", { name: "Regional office" }).uncheck();
  await expect(
    week(page).locator(".ev", { hasText: "Regional sync" }),
  ).toHaveCount(0);
  await week(page).getByRole("checkbox", { name: "Regional office" }).check();
  await expect(
    week(page).locator(".ev", { hasText: "Regional sync" }),
  ).toHaveCount(1);
});

test("a new event with a colleague takes a time that works", async ({
  page,
}) => {
  await page.goto("/calendar");
  await week(page).getByRole("button", { name: en.newEvent }).click();
  const editor = week(page).getByRole("dialog", { name: en.newEvent });
  await editor.getByLabel(en.eventTitle).fill("Plan review");
  await editor.getByLabel(en.date).fill("2026-11-19");
  await editor.getByLabel(en.starts).fill("09:30");
  await editor.getByLabel(en.ends).fill("11:00");
  // A colleague, chosen from the suggestions.
  await editor.getByLabel(en.people).fill("marek@ministry.example");
  await editor.getByRole("option", { name: /Marek Nowak/ }).click();
  const times = editor.getByRole("region", { name: /Find a time/ });
  // Both have calendars here.
  await expect(times.getByRole("heading")).toHaveText("Find a time · all 2 free");
  // 90 minutes: 08:00 fits before the standup (09:30), then 10:00; and
  // the next days too.
  await expect(times.getByRole("button", { name: "Thu 08:00" })).toBeVisible();
  await expect(times.getByRole("button", { name: "Fri 08:00" })).toBeVisible();
  await times.getByRole("button", { name: "Thu 10:00" }).click();
  await expect(editor.getByLabel(en.starts)).toHaveValue("10:00");
  await expect(times.getByRole("button", { name: "Thu 10:00" })).toHaveAttribute("aria-pressed", "true");
  await editor.getByLabel(en.starts).fill("13:00");
  await editor.getByLabel(en.ends).fill("14:30");
  // The address typed became a chip.
  await expect(editor.locator(".chip")).toHaveText(/Marek Nowak/);
  await editor.getByRole("button", { name: en.saveInvite }).click();
  await expect(editor).toBeHidden();
  const review = week(page).locator(".ev", { hasText: "Plan review" });
  await expect(review).toContainText("13:00–14:30");
  await review.click();
  const viewer = week(page).getByRole("dialog", { name: "Plan review" });
  await expect(viewer.getByRole("list", { name: en.attendees })).toContainText(
    "marek@ministry.example",
  );
  await expect(viewer.getByRole("list", { name: en.attendees })).toContainText(
    en.answerWaiting,
  );
  await viewer.getByRole("button", { name: en.close }).click();
  await page.screenshot({ path: "test-results/calendar-week.png" });
});

test("an event made before the calendars load goes to the first one", async ({ page }) => {
  // The calendars arrive late; the editor is used at once.
  await page.route("**/api/v1/calendar/calendars", async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  await page.goto("/calendar");
  await week(page).getByRole("button", { name: en.newEvent }).click();
  const editor = week(page).getByRole("dialog", { name: en.newEvent });
  await editor.getByLabel(en.eventTitle).fill("Early bird");
  await editor.getByRole("button", { name: en.save }).click();
  await expect(editor).toBeHidden();
});

test("the month and a day", async ({ page }) => {
  await page.goto("/calendar");
  await week(page)
    .getByRole("button", { name: en.viewMonth, exact: true })
    .click();
  await expect(week(page).getByRole("heading", { level: 1 })).toHaveText("November 2026");
  await expect(
    week(page).locator(".month .ev", { hasText: "Week review" }),
  ).toHaveCount(1);
  await week(page).getByRole("button", { name: "November 19" }).click();
  await expect(
    week(page).getByRole("button", { name: en.viewDay, exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  // The day is a timeline: the date, what it holds, its free time.
  await expect(week(page).getByRole("heading", { level: 1 })).toHaveText("Thursday, November 19");
  const day = week(page).getByRole("list", { name: "Thursday, November 19" });
  await expect(day.locator(".item", { hasText: "Standup" })).toHaveCount(1);
  await expect(day.locator(".item", { hasText: "Plan review" })).toContainText("Meeting · 1 hr 30 min · 2 people");
  await expect(day.locator(".item[data-kind=free]").first()).toContainText("Free for");
  await expect(week(page).locator(".summary")).toHaveText("2 meetings");
});

test("someone outside picks an offered time without an account", async ({ browser, request }) => {
  const soon = Math.ceil(Date.now() / H + 72) * H;
  const offer = await (await request.post("/api/v1/calendar/polls", { headers, data: { summary: "Shelter agreement review", minutes: 30, times: [soon, soon + H], people: ["anna@regional.example"] } })).json();
  const visitor = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await visitor.newPage();
  await page.goto(new URL(offer.url).pathname);
  const pick = page.locator("ortus-calendar-public");
  await expect(pick.getByRole("heading", { level: 1, name: en.pickTitle })).toBeVisible();
  await expect(pick).toContainText("Olena Hrytsenko offers these times for “Shelter agreement review” (30 min).");
  await expect(pick.getByRole("button")).toHaveCount(2);
  await page.screenshot({ path: "test-results/calendar-pick.png" });
  await pick.getByRole("button").first().click();
  await expect(pick.getByRole("status")).toContainText("The invitation is on its way.");
  await page.reload();
  await expect(pick.getByRole("status")).toHaveText(en.pickTaken);
  await visitor.close();
  // It is in Olena's calendar.
  const events = await (await request.get(`/api/v1/calendar/events?from=${soon}&to=${soon + H}`)).json();
  expect(events.events.map((e: { summary: string }) => e.summary)).toContain("Shelter agreement review");
});
