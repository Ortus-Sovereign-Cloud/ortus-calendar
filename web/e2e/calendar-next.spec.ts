// The calendar's Next UI (boards Calendar, CalendarWeek, EventNew), in a
// week no other test uses (11–17 January 2027), at a fixed time:
// Wednesday 13 January, 13:52, on a calendar of its own (Studio) with the
// others hidden: other tests' repeats reach every week.
// - The day as a timeline: the summary line, rows by kind with the
//   calendar's colour as an edge, Done on past ones, Join on an event with
//   a call, free gaps, Now, tasks due and reviews waiting (their apps are
//   faked here: this server has the calendar only), and the aside with
//   this week, its load and what the colours mean.
// - The seven-day week with blocks coloured by kind, the weekend and the
//   load of the week in the side panel.
// - The event dialog: the kind, people as chips with suggestions and
//   "Outside", times that work across the next days, Add a call (the
//   request carries call: true), Remind, and More keeping repeat,
//   private, all day and the calendar.
// Screens at 1440 x 900 go to test-results/screens/.
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import en from "../src/locales/en.js";

test.describe.configure({ mode: "serial" });

const H = 3_600_000;
const M = 60_000;
// Monday 11 January 2027, 00:00 UTC (the tests run in UTC).
const MON = Date.UTC(2027, 0, 11);
const WED = MON + 2 * 24 * H;
const NOW = WED + 13 * H + 52 * M;
const headers = { "X-Requested-With": "ortus" };
const CALL = "/calls?room=client-review";

const app = (page: Page) => page.locator("ortus-calendar-week");
let studio = "";

async function add(
  request: APIRequestContext,
  body: Record<string, unknown>,
): Promise<{ id: string }> {
  const r = await request.post("/api/v1/calendar/events", {
    headers,
    data: { calendar: studio, allDay: false, location: "", description: "", attendees: [], repeat: "none", ...body },
  });
  expect(r.status(), await r.text()).toBe(200);
  return r.json();
}

/** The apps on: as the server says, with tasks, docs and chat besides. */
async function withApps(page: Page): Promise<void> {
  await page.route("**/api/v1/apps", async (route) => {
    // A request the page gave up on is gone: nothing to answer.
    const response = await route.fetch().catch(() => null);
    if (!response) return;
    const json = await response.json().catch(() => null);
    if (!json) return;
    for (const id of ["tasks", "docs", "chat"])
      json.apps.push({ id, group: "organise", path: `/${id}` });
    await route.fulfill({ response, json }).catch(() => undefined);
  });
}

test.beforeAll(async ({ request }) => {
  for (const [email, name] of [
    ["daniel@ministry.example", "Daniel Okafor"],
    ["sofia@ministry.example", "Sofia Marin"],
  ])
    await request.post("/api/v1/admin/users", {
      headers,
      data: { email, name, role: "member", groups: [], language: "en" },
    });
  studio = (
    await (
      await request.post("/api/v1/calendar/calendars", {
        headers,
        data: { name: "Studio", color: "teal" },
      })
    ).json()
  ).id;
  // Wednesday, the day of the timeline.
  await add(request, {
    summary: "Render review",
    start: WED + 9 * H,
    end: WED + 10 * H,
    kind: "focus",
  });
  await add(request, {
    summary: "Competition entry",
    start: WED + 11 * H,
    end: WED + 11 * H + 30 * M,
    kind: "deadline",
  });
  await add(request, {
    summary: "Client review, Harbour Library",
    start: WED + 15 * H,
    end: WED + 15 * H + 45 * M,
    kind: "meeting",
    location: "Harbour Library",
    attendees: ["daniel@ministry.example", "sofia@ministry.example"],
  });
  await add(request, {
    summary: "Wola Courtyards design sync",
    start: WED + 16 * H + 30 * M,
    end: WED + 17 * H,
    kind: "room",
    location: "Room 2",
  });
  await add(request, {
    summary: "Drawings",
    start: WED + 17 * H,
    end: WED + 18 * H,
    kind: "focus",
  });
  // The rest of the week, the weekend too.
  await add(request, {
    summary: "Studio stand-up",
    start: MON + 14 * H,
    end: MON + 14 * H + 30 * M,
  });
  await add(request, {
    summary: "Wola sync",
    start: MON + 24 * H + 10 * H,
    end: MON + 24 * H + 11 * H + 30 * M,
    kind: "room",
    location: "#wola-courtyards",
  });
  await add(request, {
    summary: "Site visit",
    start: MON + 3 * 24 * H + 8 * H,
    end: MON + 3 * 24 * H + 9 * H + 30 * M,
    location: "Harbour Library",
  });
  await add(request, {
    summary: "Studio drinks",
    start: MON + 5 * 24 * H + 17 * H,
    end: MON + 5 * 24 * H + 18 * H,
  });
});

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  // Only Studio shows (the calendar's own setting, kept in the browser).
  const calendars: { id: string }[] = (
    await (await page.request.get("/api/v1/calendar/calendars")).json()
  ).calendars;
  const others = calendars.map((c) => c.id).filter((id) => id !== studio);
  await page.addInitScript(
    (hidden) => localStorage.setItem("ortus.calendar.hidden", JSON.stringify(hidden)),
    others,
  );
});

test("the day is a timeline: kinds, Done, Join, free gaps, Now, tasks and reviews", async ({
  page,
}) => {
  await withApps(page);
  // The client review has a call (made through chat, which is not here).
  await page.route("**/api/v1/calendar/events?**", async (route) => {
    const response = await route.fetch().catch(() => null);
    if (!response) return;
    const json = await response.json().catch(() => null);
    if (!json) return;
    for (const e of json.events)
      if (e.summary === "Client review, Harbour Library") e.call = CALL;
    await route.fulfill({ response, json }).catch(() => undefined);
  });
  await page.route("**/api/v1/tasks/mine", (route) =>
    route.fulfill({
      json: {
        tasks: [
          {
            id: "t1",
            project: "p1",
            projectName: "Harbour Library",
            title: "Send the drawings",
            dueAt: WED + 12 * H,
            state: "open",
          },
          {
            id: "t2",
            project: "p1",
            title: "Next week's task",
            dueAt: WED + 7 * 24 * H,
            state: "open",
          },
        ],
      },
    }),
  );
  await page.route("**/api/v1/docs/reviews/mine", (route) =>
    route.fulfill({
      json: {
        waiting: [
          {
            id: "r1",
            name: "Invoice approval with Sofia",
            by: "Sofia Marin",
            steps: [{ user: "someone", state: "current", dueAt: WED + 16 * H }],
          },
        ],
      },
    }),
  );
  await page.goto(`/calendar?view=day&date=${WED}`);
  const cal = app(page);
  await expect(
    cal.getByRole("heading", { level: 1, name: "Wednesday, January 13" }),
  ).toBeVisible();
  // One meeting; the focus after now is what is left.
  await expect(cal.locator(".summary")).toHaveText("1 meeting · 1 hr of focus left");
  const day = cal.getByRole("list", { name: "Wednesday, January 13" });
  const item = (text: string) => day.locator(".item", { hasText: text });

  // Colour by kind, the calendar's own as the edge.
  await expect(item("Render review")).toHaveAttribute("data-kind", "focus");
  await expect(item("Competition entry")).toHaveAttribute("data-kind", "deadline");
  await expect(item("Client review")).toHaveAttribute("data-kind", "meeting");
  await expect(item("Wola Courtyards")).toHaveAttribute("data-kind", "room");
  expect(
    await item("Render review").evaluate((el) => getComputedStyle(el).getPropertyValue("--k").trim()),
  ).toBe("#c6f06b");
  expect(
    await item("Wola Courtyards").evaluate((el) => getComputedStyle(el).getPropertyValue("--k").trim()),
  ).toBe("#4fd1c5");
  expect(
    await item("Render review").evaluate((el) => getComputedStyle(el).borderInlineStartWidth),
  ).toBe("3px");

  // Past ones are done; the call has Join.
  await expect(item("Render review")).toContainText("Focus · 1 hr");
  await expect(item("Render review")).toContainText(en.done);
  await expect(item("Client review")).toContainText("Call · 45 min · 3 people · Harbour Library");
  await expect(item("Client review").getByRole("link", { name: /^Join/ })).toHaveAttribute("href", CALL);
  await expect(item("Client review")).not.toContainText(en.done);
  await expect(item("Wola Courtyards").getByRole("link", { name: /^Join/ })).toHaveCount(0);

  // A task due and a review waiting, from their apps.
  await expect(item("Send the drawings")).toHaveAttribute("data-kind", "deadline");
  await expect(item("Send the drawings")).toContainText("Deadline · Harbour Library");
  await expect(item("Send the drawings").getByRole("link")).toHaveAttribute("href", "/tasks?project=p1&task=t1");
  await expect(item("Invoice approval")).toHaveAttribute("data-kind", "approval");
  await expect(item("Invoice approval")).toContainText("Approval · Sofia Marin");
  await expect(item("Invoice approval").getByRole("link")).toHaveAttribute("href", "/docs?review=r1");
  await expect(day.locator(".item", { hasText: "Next week's task" })).toHaveCount(0);

  // Now, then the free hour until the call.
  const rows = day.locator(":scope > li");
  const texts = await rows.allInnerTexts();
  const nowAt = texts.findIndex((text) => text.includes("13:52"));
  expect(nowAt).toBeGreaterThan(0);
  await expect(day.locator(".now-row")).toContainText("Now, 13:52");
  expect(texts[nowAt - 1]).toContain("Send the drawings");
  expect(texts[nowAt + 1]).toContain("Free for 1 hour");
  await expect(day.locator(".item[data-kind=free]").first()).toHaveAttribute("data-kind", "free");
  // And the 45 minutes between the call and the room (a review due at
  // 16:00 takes no time).
  await expect(day.locator(".item[data-kind=free]")).toHaveCount(2);
  await expect(day.locator(".item[data-kind=free]").nth(1)).toContainText("Free for 45 minutes");

  // This week, its load, what the colours mean.
  const aside = cal.getByRole("complementary", { name: en.thisWeek });
  await expect(aside.getByRole("button", { name: "Wednesday, January 13" })).toHaveAttribute("aria-pressed", "true");
  await expect(aside.getByRole("button", { name: "Wednesday, January 13" })).toHaveAttribute("aria-current", "date");
  await expect(aside.getByText(en.loadThisWeek)).toBeVisible();
  await expect(aside.locator(".load p")).toHaveText(/meetings · .* focus · .* free/);
  await expect(aside.getByRole("listitem")).toHaveText([
    en.legendMeetings,
    en.focusTime,
    en.legendDeadlines,
    en.legendRooms,
  ]);
  await expect(aside.getByRole("checkbox").first()).toBeVisible();
  await page.screenshot({ path: "test-results/screens/next-ui-calendar-day.png" });

  // The free gap makes an event there; a day of the strip goes to it.
  await day.getByRole("button", { name: "Free for 1 hour" }).click();
  const editor = cal.getByRole("dialog", { name: en.newEvent });
  await expect(editor.getByLabel(en.starts)).toHaveValue("14:00");
  await expect(editor.getByLabel(en.ends)).toHaveValue("15:00");
  await editor.getByRole("button", { name: en.cancel }).click();
  await aside.getByRole("button", { name: "Thursday, January 14" }).click();
  await expect(cal.getByRole("heading", { level: 1 })).toHaveText("Thursday, January 14");
  await expect(cal.locator(".item", { hasText: "Site visit" })).toBeVisible();
});

test("the week has seven days, blocks coloured by kind and the week's load", async ({
  page,
}) => {
  await page.goto(`/calendar?view=week&date=${MON}`);
  const cal = app(page);
  await expect(cal.getByRole("heading", { level: 1 })).toHaveText(/Jan 11\s–\s17, 2027/);
  await expect(cal.locator(".col")).toHaveCount(7);
  await expect(cal.locator(".heads > div")).toHaveCount(8);
  // The weekend is there.
  await expect(cal.locator(".ev", { hasText: "Studio drinks" })).toBeVisible();
  // Two lines of title, then the place.
  const wola = cal.locator(".ev", { hasText: "Wola sync" });
  await expect(wola).toHaveAttribute("data-kind", "room");
  await expect(wola.locator("span")).toHaveText("#wola-courtyards");
  await expect(cal.locator(".ev", { hasText: "Render review" })).toHaveAttribute("data-kind", "focus");
  await expect(cal.locator(".ev", { hasText: "Competition entry" })).toHaveAttribute("data-kind", "deadline");
  await expect(cal.locator(".ev", { hasText: "Studio stand-up" })).toHaveAttribute("data-kind", "meeting");
  expect(
    await wola.evaluate((el) => getComputedStyle(el).getPropertyValue("--k").trim()),
  ).toBe("#4fd1c5");
  expect(
    await cal
      .locator(".ev", { hasText: "Studio stand-up" })
      .evaluate((el) => getComputedStyle(el).getPropertyValue("--k").trim()),
  ).toBe("#8ea2ff");
  // Now, on Wednesday.
  await expect(cal.locator(`.col[data-day="${WED}"] .now`)).toBeVisible();
  // The side panel: the small month, the calendars, this week's load.
  const panel = cal.getByRole("complementary", { name: en.calendars });
  await expect(panel.getByRole("grid", { name: "January 2027" })).toBeVisible();
  await expect(panel.getByRole("group", { name: en.calendars }).getByRole("checkbox")).not.toHaveCount(0);
  await expect(panel.getByRole("heading", { name: en.thisWeek })).toBeVisible();
  await expect(panel.locator(".load p")).toHaveText(/meetings · .* focus · .* free/);
  await page.screenshot({ path: "test-results/screens/next-ui-calendar-week.png" });
});

test("a new event: kind, people as chips, times across days, a call, a reminder, More", async ({
  page,
}) => {
  await withApps(page);
  let sent: Record<string, unknown> | null = null;
  await page.route("**/api/v1/calendar/events", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON();
    sent = body;
    // The call needs chat and an invitation outside needs mail, which this
    // server does not have: the event is made without them.
    await route.continue({
      postData: JSON.stringify({
        ...body,
        call: false,
        attendees: body.attendees.filter((a: string) => a.endsWith("@ministry.example")),
      }),
    });
  });
  await page.goto(`/calendar?view=week&date=${MON}`);
  const cal = app(page);
  await cal.getByRole("button", { name: en.newEvent }).click();
  const editor = cal.getByRole("dialog", { name: en.newEvent });
  await editor.getByLabel(en.eventTitle).fill("Site visit, Harbour Library");

  // The kind: a meeting unless chosen.
  const kinds = editor.getByRole("group", { name: en.kind });
  await expect(kinds.getByRole("radio")).toHaveCount(4);
  await expect(kinds.getByRole("radio", { name: en.kindMeeting })).toBeChecked();
  await kinds.getByRole("radio", { name: en.kindRoom }).check();
  await expect(kinds.getByRole("radio", { name: en.kindMeeting })).not.toBeChecked();

  await editor.getByLabel(en.date).fill("2027-01-14");
  await editor.getByLabel(en.starts).fill("10:00");
  await editor.getByLabel(en.ends).fill("11:30");
  await editor.getByLabel(en.location).fill("Harbour Library site, gate B");

  // People: a colleague from the suggestions, someone outside by address.
  const people = editor.getByRole("combobox", { name: en.people });
  await people.pressSequentially("dani");
  await editor.getByRole("option", { name: /Daniel Okafor/ }).click();
  await people.fill("jonas@studio.example");
  await people.press("Enter");
  const chips = editor.locator(".chip");
  await expect(chips).toHaveCount(2);
  await expect(chips.nth(0)).toContainText("Daniel Okafor");
  await expect(chips.nth(0)).not.toContainText(en.outside);
  await expect(chips.nth(1)).toContainText("jonas@studio.example");
  await expect(chips.nth(1)).toContainText(en.outside);
  await expect(editor.getByRole("button", { name: "Remove Daniel Okafor" })).toBeVisible();

  // Times that work for the two with calendars here, over several days.
  const find = editor.getByRole("region", { name: /Find a time/ });
  await expect(find.getByRole("heading")).toHaveText("Find a time · all 2 free");
  // Two times a day from Thursday on, the weekend left out.
  await expect(find.getByRole("button", { name: /^Thu / })).toHaveCount(2);
  await expect(find.getByRole("button", { name: /^(Sat|Sun) / })).toHaveCount(0);
  await expect(find.getByRole("button", { name: /^Fri / })).toHaveCount(2);
  await expect(find.getByRole("button", { name: /^Mon / })).toHaveCount(2);
  await find.getByRole("button", { name: "Fri 08:00" }).click();
  await expect(find.getByRole("button", { name: "Fri 08:00" })).toHaveAttribute("aria-pressed", "true");
  await expect(editor.getByLabel(en.date)).toHaveValue("2027-01-15");
  await expect(editor.getByLabel(en.starts)).toHaveValue("08:00");
  await expect(editor.getByLabel(en.ends)).toHaveValue("09:30");

  await editor.getByRole("checkbox", { name: en.addCall }).check();
  await editor.getByLabel(en.remind).selectOption({ label: "15 minutes before" });
  await expect(editor.getByLabel(en.remind).locator("option")).toHaveText([
    "None",
    "At the start",
    "5 minutes before",
    "15 minutes before",
    "30 minutes before",
    "1 hour before",
    "1 day before",
  ]);
  await editor.getByLabel(en.description).fill("Check the slab openings on level 2. Bring hard hats.");
  // Times are 24-hour, typed or picked.
  await expect(editor.getByLabel(en.starts)).toHaveAttribute("pattern", /2\[0-3\]/);
  await page.screenshot({ path: "test-results/screens/next-ui-event-new.png" });

  // More: repeat, private, all day and the calendar.
  await expect(editor.getByLabel(en.repeat)).toBeHidden();
  await editor.getByText(en.more, { exact: true }).click();
  await expect(editor.getByRole("checkbox", { name: en.allDay })).toBeVisible();
  await expect(editor.getByLabel(en.calendarField)).toBeVisible();
  await editor.getByLabel(en.repeat).selectOption("weekly");
  await editor.getByRole("checkbox", { name: en.private }).check();

  await editor.getByRole("button", { name: en.saveInvite }).click();
  await expect(editor).toBeHidden();
  expect(sent).toMatchObject({
    summary: "Site visit, Harbour Library",
    kind: "room",
    focus: false,
    call: true,
    remind: 15,
    repeat: "weekly",
    private: true,
    attendees: ["daniel@ministry.example", "jonas@studio.example"],
    start: Date.UTC(2027, 0, 15, 8),
    end: Date.UTC(2027, 0, 15, 9, 30),
  });

  // It is there as a room, with its reminder; the edit keeps everything.
  const made = cal.locator(".ev", { hasText: "Site visit, Harbour Library" });
  await expect(made).toHaveAttribute("data-kind", "room");
  await made.click();
  const viewer = cal.getByRole("dialog", { name: "Site visit, Harbour Library" });
  await expect(viewer).toContainText("Room · Friday, January 15");
  await expect(viewer).toContainText("Remind: 15 minutes before");
  await viewer.getByRole("button", { name: en.edit }).click();
  const edit = cal.getByRole("dialog", { name: en.editEvent });
  await expect(edit.getByRole("radio", { name: en.kindRoom })).toBeChecked();
  await expect(edit.locator(".chip")).toHaveCount(1);
  await expect(edit.getByLabel(en.remind)).toHaveValue("15");
  await edit.getByText(en.more, { exact: true }).click();
  await expect(edit.getByLabel(en.repeat)).toHaveValue("weekly");
  await expect(edit.getByRole("checkbox", { name: en.private })).toBeChecked();
  // Taking the person away and the reminder off; the call is left out (kept).
  await edit.getByRole("button", { name: /^Remove .*daniel/i }).click();
  await expect(edit.locator(".chip")).toHaveCount(0);
  await edit.getByLabel(en.remind).selectOption({ label: "None" });
  let changed: Record<string, unknown> | null = null;
  await page.route("**/api/v1/calendar/events/*", async (route) => {
    if (route.request().method() === "PUT") changed = route.request().postDataJSON();
    await route.continue();
  });
  await edit.getByRole("button", { name: en.save, exact: true }).click();
  await expect(edit).toBeHidden();
  expect(changed).toMatchObject({ remind: null, attendees: [] });
  expect(changed).not.toHaveProperty("call");
});

test("with nobody invited the dialog saves, and focus is a kind", async ({ page }) => {
  await page.goto(`/calendar?view=week&date=${MON}`);
  const cal = app(page);
  await cal.getByRole("button", { name: en.newEvent }).click();
  const editor = cal.getByRole("dialog", { name: en.newEvent });
  await editor.getByLabel(en.eventTitle).fill("Quiet drawing");
  await editor.getByRole("radio", { name: en.kindFocus }).check();
  await editor.getByLabel(en.date).fill("2027-01-12");
  await editor.getByLabel(en.starts).fill("14:00");
  await editor.getByLabel(en.ends).fill("16:00");
  // No people, no times to find; no call without chat.
  await expect(editor.getByRole("region", { name: /Find a time/ })).toHaveCount(0);
  await expect(editor.getByRole("checkbox", { name: en.addCall })).toHaveCount(0);
  await editor.getByRole("button", { name: en.save, exact: true }).click();
  await expect(editor).toBeHidden();
  const quiet = cal.locator(".ev", { hasText: "Quiet drawing" });
  await expect(quiet).toHaveAttribute("data-kind", "focus");
  await expect(quiet).toHaveClass(/focus/);
});
