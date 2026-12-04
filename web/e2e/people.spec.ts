// People (board People): everyone as a list with a profile beside it, a
// group, and one's own contacts made, found, changed and removed.
// - The filter group: Everyone, Groups (a group with its people and a way
//   back) and Contacts; the search finds by name, job title and place.
// - A profile: job title, place and local time (from the person's own
//   settings, at a fixed time), Email (mail to), Phone, Groups and Local
//   time; Message and Call open a direct room in Chat and its call, and
//   Schedule a new event with them in the calendar. Chat, Calls and Drive
//   are not in this server: their answers are faked here, as are Rooms
//   you share and Files shared with you.
// The screen at 1440 x 900 goes to test-results/screens/.
import { expect, test, type Page, type Route } from "@playwright/test";
import en from "../src/locales/en.js";
import { axe } from "./axe.js";

test.describe.configure({ mode: "serial" });

const people = (page: Page) => page.locator("ortus-people-app");
const headers = { "X-Requested-With": "ortus" };
// Wednesday 13 January 2027, 12:52 UTC: 14:52 in Kyiv, 13:52 in Warsaw.
const NOW = Date.UTC(2027, 0, 13, 12, 52);
const H = 3_600_000;

interface Row {
  id: string;
  name: string;
  email: string;
  groups: string[];
  title: string;
  phone: string;
  place: string;
  time_zone: string;
}

test.beforeAll(async ({ request }) => {
  for (const [email, name] of [
    ["katarzyna@ministry.example", "Katarzyna Lis"],
    ["sam@ministry.example", "Sam Kim"],
  ]) {
    await request.post("/api/v1/admin/users", { headers, data: { email, name, role: "member", groups: ["flood-team"], language: "en" } });
  }
  // The owner's own card, as set in My settings.
  expect((await request.put("/api/v1/me/profile", { headers, data: { title: "Head of operations", phone: "+00 44 200 300", place: "Kyiv" } })).status()).toBe(200);
  expect((await request.put("/api/v1/me/preferences", { headers, data: { time_zone: "Europe/Kyiv" } })).status()).toBe(200);
});

/** The apps the server has, with chat, calls and drive besides. */
async function withApps(page: Page): Promise<void> {
  await page.route("**/api/v1/apps", async (route) => {
    const response = await route.fetch().catch(() => null);
    if (!response) return;
    const json = await response.json().catch(() => null);
    if (!json) return;
    for (const id of ["chat", "calls", "drive"]) json.apps.push({ id, group: "communicate", path: `/${id}` });
    await route.fulfill({ response, json }).catch(() => undefined);
  });
}

/** The directory as the server gives it, with these cards added. */
async function withCards(page: Page, cards: Record<string, Partial<Row>>): Promise<void> {
  await page.route("**/api/v1/people/directory?**", async (route) => {
    const response = await route.fetch().catch(() => null);
    if (!response) return;
    const json = (await response.json().catch(() => null)) as { people: Row[] } | null;
    if (!json) return;
    for (const p of json.people) Object.assign(p, cards[p.email] ?? {});
    await route.fulfill({ response, json }).catch(() => undefined);
  });
}

const fulfil = (route: Route, json: unknown) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(json) });

test("everyone with a profile beside the list; a group; the search", async ({ page }) => {
  await page.goto("/people");
  const list = people(page).getByRole("list", { name: en.everyone });
  await expect(list).toContainText("Katarzyna Lis");
  await expect(list).toContainText("Olena Hrytsenko");
  await expect(people(page).getByRole("group", { name: en.show }).getByRole("button", { name: en.everyone })).toHaveAttribute("aria-pressed", "true");
  // The subtitle: the organisation's name and how many people.
  await expect(people(page).locator(".sub").first()).toContainText(/\d+ people/);
  // A wide screen always has a profile open; choosing another opens theirs.
  await expect(people(page).getByRole("complementary")).toBeVisible();
  await list.getByRole("button", { name: /Sam Kim/ }).click();
  await expect(list.getByRole("button", { name: /Sam Kim/ })).toHaveAttribute("aria-current", "true");
  const profile = people(page).getByRole("complementary", { name: "Sam Kim" });
  await expect(profile.getByRole("definition").filter({ hasText: "flood-team" })).toBeVisible();
  await expect(profile.getByRole("link", { name: "Write to sam@ministry.example" })).toHaveAttribute("href", "/mail/compose?to=sam%40ministry.example");
  await expect(profile.getByRole("link", { name: en.schedule })).toHaveAttribute("href", "/calendar?new=1&with=sam%40ministry.example");
  // Chat and Calls are not installed here: no Message, no Call.
  await expect(profile.getByRole("button", { name: en.message })).toHaveCount(0);
  await expect(profile.getByRole("button", { name: en.callPerson })).toHaveCount(0);
  // The search: by name, by job title, by place.
  const search = people(page).getByRole("searchbox", { name: en.searchPeople });
  await search.fill("katar");
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await search.fill("head of operations");
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list).toContainText("Olena Hrytsenko");
  await search.fill("kyiv");
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await search.fill("");
  // Groups: the groups, then one with its people and a way back.
  await people(page).getByRole("group", { name: en.show }).getByRole("button", { name: en.groupsFilter }).click();
  await expect(people(page).getByRole("complementary")).toHaveCount(0);
  await people(page).getByRole("list", { name: en.groupsFilter }).getByRole("button", { name: /flood-team/ }).click();
  await expect(people(page).getByRole("region", { name: "flood-team" })).toContainText("2 members");
  await expect(people(page).getByRole("list", { name: "flood-team" }).getByRole("listitem")).toHaveCount(2);
  await expect(people(page).getByRole("complementary")).toBeVisible();
  await people(page).getByRole("button", { name: en.back }).click();
  await expect(people(page).getByRole("list", { name: en.groupsFilter })).toBeVisible();
  // The filter stays in the address.
  await people(page).getByRole("group", { name: en.show }).getByRole("button", { name: en.contactsFilter }).click();
  await expect(page).toHaveURL(/section=contacts/);
});

test("one's own profile: job title, place, local time, phone; no Message or Call to oneself", async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await withApps(page);
  await page.goto("/people?person=olena@ministry.example");
  const profile = people(page).getByRole("complementary", { name: "Olena Hrytsenko" });
  await expect(profile).toContainText("Head of operations");
  await expect(profile.locator(".where")).toHaveText("14:52 in Kyiv");
  const dl = profile.locator("dl");
  await expect(dl).toContainText(en.phone);
  await expect(dl.getByRole("link", { name: "+00 44 200 300" })).toHaveAttribute("href", "tel:+0044200300");
  await expect(dl).toContainText(en.localTime);
  await expect(dl).toContainText("14:52 · Europe/Kyiv");
  // The row: job title · local time.
  await expect(people(page).getByRole("list", { name: en.everyone }).getByRole("button", { name: /Olena Hrytsenko/ })).toContainText("Head of operations · 14:52");
  await expect(profile.getByRole("button", { name: en.message })).toHaveCount(0);
  await expect(profile.getByRole("link", { name: en.schedule })).toHaveCount(0);
});

test("Message and Call open a direct room; rooms and files shared; Schedule opens a new event", async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await withApps(page);
  await withCards(page, { "sam@ministry.example": { title: "Hydrologist", place: "Warsaw office", time_zone: "Europe/Warsaw", phone: "+00 512 004 118" } });
  const sam = (await (await page.request.get("/api/v1/people/directory?q=sam%40ministry", { headers })).json()).people[0] as Row;
  const mxid = (id: string) => `@${id}:localhost`;
  const posted: unknown[] = [];
  await page.route("**/api/v1/chat/rooms", async (route) => {
    if (route.request().method() === "POST") {
      posted.push(route.request().postDataJSON());
      return fulfil(route, { id: "dm-sam", kind: "direct", name: null, state: "join", members: [], people: {} });
    }
    return fulfil(route, {
      rooms: [
        { id: "r-flood", kind: "channel", name: "flood-response", state: "join", unread: 0 },
        { id: "r-board", kind: "private", name: "Board", state: "join", unread: 0 },
        { id: "r-invited", kind: "channel", name: "invited-only", state: "invite", unread: 0 },
        { id: "dm-sam", kind: "direct", name: null, state: "join", unread: 0, with: [mxid(sam.id)] },
      ],
      people: {},
      me: mxid("me"),
    });
  });
  await page.route("**/api/v1/chat/rooms/*", (route) => {
    const id = route.request().url().split("/").pop();
    const members = id === "r-flood" ? [mxid(sam.id), mxid("me"), mxid("x")] : [mxid("me"), mxid("x")];
    return fulfil(route, {
      id,
      kind: id === "r-flood" ? "channel" : "private",
      name: id === "r-flood" ? "flood-response" : "Board",
      state: "join",
      members: members.map((m) => ({ id: m, state: "join", role: "member" })),
      people: Object.fromEntries(members.map((m) => [m, m === mxid(sam.id) ? { name: "Sam Kim", email: "sam@ministry.example", local: true } : { name: "Someone", email: `${m.slice(1, 4)}@ministry.example`, local: true }])),
    });
  });
  await page.route("**/api/v1/drive/shared", (route) =>
    fulfil(route, {
      items: [
        { id: "f-gauges", kind: "file", name: "River gauges, January", mime: "text/csv", owner: "Sam Kim", mine: false, modifiedAt: NOW - 2 * H },
        { id: "d-plan", kind: "file", name: "Evacuation plan", mime: "application/vnd.ortus.doc", owner: "Sam Kim", mine: false, modifiedAt: NOW - 24 * H },
        { id: "f-other", kind: "file", name: "Someone else's file", mime: "text/plain", owner: "Katarzyna Lis", mine: false, modifiedAt: NOW },
      ],
    }),
  );
  await page.goto("/people?person=sam@ministry.example");
  const profile = people(page).getByRole("complementary", { name: "Sam Kim" });
  await expect(profile).toContainText("Hydrologist");
  await expect(profile.locator(".where")).toHaveText("13:52 in Warsaw office");
  const rooms = profile.getByRole("region", { name: en.roomsShared });
  await expect(rooms.getByRole("link")).toHaveCount(1);
  await expect(rooms.getByRole("link", { name: /#flood-response/ })).toHaveAttribute("href", "/chat?room=r-flood");
  await expect(rooms).toContainText("3 people");
  const files = profile.getByRole("region", { name: en.filesShared });
  await expect(files.getByRole("link")).toHaveCount(2);
  await expect(files.getByRole("link", { name: /River gauges/ })).toHaveAttribute("href", "/drive?file=f-gauges");
  await expect(files.getByRole("link", { name: /River gauges/ })).toContainText("today");
  await expect(files.getByRole("link", { name: /Evacuation plan/ })).toHaveAttribute("href", "/docs?doc=d-plan");
  await expect(files.getByRole("link", { name: /Evacuation plan/ })).toContainText("yesterday");

  await profile.getByRole("button", { name: en.message }).click();
  await page.waitForURL("**/chat?room=dm-sam");
  expect(posted).toEqual([{ kind: "direct", members: ["sam@ministry.example"] }]);

  await page.goto("/people?person=sam@ministry.example");
  await people(page).getByRole("complementary", { name: "Sam Kim" }).getByRole("button", { name: en.callPerson }).click();
  await page.waitForURL("**/calls?room=dm-sam");
  expect(posted).toHaveLength(2);

  // Schedule: the calendar opens a new event with them invited, and the
  // address forgets it.
  await page.goto("/people?person=sam@ministry.example");
  await people(page).getByRole("complementary", { name: "Sam Kim" }).getByRole("link", { name: en.schedule }).click();
  const editor = page.locator("ortus-calendar-week").getByRole("dialog", { name: en.newEvent });
  await expect(editor).toBeVisible();
  await expect(editor.locator(".chip")).toContainText("sam@ministry.example");
  await expect(page).toHaveURL(/\/calendar$/);
});

test.describe("the whole screen", () => {
  // axe goes in past the page's CSP.
  test.use({ bypassCSP: true });

  test("the People screen at 1440 x 900, with a whole profile, passes axe", async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await withApps(page);
  const row = (id: string, name: string, email: string, title: string, place: string, time_zone: string, groups: string[] = []): Row => ({ id, name, email, title, place, time_zone, groups, phone: "" });
  const shown = [
    row("u-katarzyna", "Katarzyna Lis", "katarzyna@ministry.example", "Flood coordinator", "Kraków", "Europe/Warsaw", ["flood-team"]),
    { ...row("u-daniel", "Daniel Okafor", "daniel@ministry.example", "Project architect", "Kraków", "Europe/Warsaw", ["flood-team", "planning"]), phone: "+48 512 004 118" },
    row("u-sofia", "Sofia Marin", "sofia@ministry.example", "Office manager", "Warsaw office", ""),
    row("u-aiko", "Aiko Tanaka", "aiko@ministry.example", "Designer", "Tokyo", "Asia/Tokyo"),
    row("u-olena", "Olena Hrytsenko", "olena@ministry.example", "Head of operations", "Kyiv", "Europe/Kyiv"),
    row("u-piotr", "Piotr Wiśniewski", "piotr@ministry.example", "Architect", "Gdańsk", "Europe/Warsaw"),
  ];
  await page.route("**/api/v1/people/directory?**", (route) => fulfil(route, { people: shown, total: shown.length }));
  await page.route("**/api/v1/chat/rooms", (route) =>
    fulfil(route, { rooms: [{ id: "r1", kind: "channel", name: "harbour-library", state: "join" }, { id: "r2", kind: "channel", name: "wola-courtyards", state: "join" }], people: {}, me: "@u-olena:localhost" }),
  );
  await page.route("**/api/v1/chat/rooms/*", (route) => {
    const id = route.request().url().split("/").pop()!;
    const n = id === "r1" ? 6 : 8;
    const members = ["@u-daniel:localhost", ...Array.from({ length: n - 1 }, (_, i) => `@m${i}:localhost`)];
    return fulfil(route, {
      id,
      kind: "channel",
      name: id === "r1" ? "harbour-library" : "wola-courtyards",
      state: "join",
      members: members.map((m) => ({ id: m, state: "join", role: "member" })),
      people: Object.fromEntries(members.map((m) => [m, { name: m, email: m === "@u-daniel:localhost" ? "daniel@ministry.example" : `${m.slice(1, 3)}@ministry.example`, local: true }])),
    });
  });
  await page.route("**/api/v1/drive/shared", (route) =>
    fulfil(route, {
      items: [
        { id: "f1", kind: "file", name: "Area schedule, Harbour Library", mime: "application/pdf", owner: "Daniel Okafor", modifiedAt: NOW - H },
        { id: "f2", kind: "file", name: "Façade renders, rev D", mime: "image/png", owner: "Daniel Okafor", modifiedAt: NOW - 24 * H },
      ],
    }),
  );
  await page.goto("/people?person=daniel@ministry.example");
  const profile = people(page).getByRole("complementary", { name: "Daniel Okafor" });
  await expect(profile.locator(".where")).toHaveText("13:52 in Kraków");
  await expect(profile.getByRole("region", { name: en.filesShared }).getByRole("link")).toHaveCount(2);
  await expect(profile.getByRole("region", { name: en.roomsShared }).getByRole("link")).toHaveCount(2);
  await page.mouse.move(0, 0);
  await page.screenshot({ path: "test-results/screens/next-ui-people.png" });
  expect(await axe(page)).toEqual([]);
  });
});

test("contacts are made, found, changed and removed", async ({ page }) => {
  await page.goto("/people?section=contacts");
  await expect(people(page).getByRole("group", { name: en.show }).getByRole("button", { name: en.contactsFilter })).toHaveAttribute("aria-pressed", "true");
  await expect(people(page).getByRole("status")).toHaveText(en.peopleEmpty);
  await people(page).getByRole("button", { name: en.newContact }).click();
  const dialog = people(page).getByRole("dialog", { name: en.newContact });
  await dialog.getByLabel(en.contactName).fill("Anna Kowalska");
  await dialog.getByLabel(en.email).fill("anna@regional.example");
  await dialog.getByLabel(en.phone).fill("+00 100 300 117");
  await dialog.getByLabel(en.org).fill("Regional office");
  await dialog.getByLabel(en.jobTitle).fill("Regional coordinator");
  await dialog.getByRole("button", { name: en.save }).click();
  const list = people(page).getByRole("list", { name: en.contactsFilter });
  await expect(list).toContainText("Regional coordinator");
  await expect(list).toContainText("Regional office");
  await expect(list).toContainText("+00 100 300 117");
  await expect(list.getByRole("link", { name: "Write to anna@regional.example" })).toHaveAttribute("href", "/mail/compose?to=anna%40regional.example");
  await page.screenshot({ path: "test-results/people.png" });
  await people(page).getByRole("searchbox", { name: en.searchPeople }).fill("regional");
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await people(page).getByRole("searchbox", { name: en.searchPeople }).fill("nobody-like-this");
  await expect(people(page).getByRole("status")).toHaveText(en.noPeople);
  await people(page).getByRole("searchbox", { name: en.searchPeople }).fill("");
  await list.getByRole("button", { name: "Edit Anna Kowalska" }).click();
  const edit = people(page).getByRole("dialog", { name: en.editContact });
  await edit.getByLabel(en.phone).fill("+00 100 300 118");
  await edit.getByRole("button", { name: en.save }).click();
  await expect(list).toContainText("+00 100 300 118");
  await list.getByRole("button", { name: "Edit Anna Kowalska" }).click();
  await people(page).getByRole("dialog", { name: en.editContact }).getByRole("button", { name: en.delete }).click();
  await expect(people(page).getByRole("status")).toHaveText(en.peopleEmpty);
});
