// People (board People): the organisation's people as a list with a
// profile beside it, its groups, and one's own contacts, with search
// (name, address, job title, place). A profile shows what the person set
// in their own settings (job title, phone, place, time zone: their local
// time), Message and Call (a direct room in Chat and its call, when those
// apps are installed), Schedule (a new event with them), the rooms one
// shares with them and the files they shared with one. Contacts are made
// and changed here (and sync to phones over CardDAV). On a phone: the
// list, then the profile in its place with a way back.
import { ApiError, LitElement, LocalizeController, call, controls, css, customElement, html, me, nothing, query, repeat, state } from "ortus-kit";
import { t } from "./i18n.js";

interface Colleague {
  id: string;
  name: string;
  email: string;
  groups: string[];
  title: string;
  phone: string;
  place: string;
  time_zone: string;
}

interface GroupInfo {
  id: string;
  name: string;
  members: number;
}

interface Contact {
  id: string;
  name: string;
  emails: string[];
  phones: string[];
  org: string;
  title: string;
  note: string;
}

/** A chat room as GET /chat/rooms lists it. */
interface ChatRoom {
  id: string;
  kind: string;
  name: string | null;
  state: string | null;
}

/** A chat room as GET /chat/rooms/:room gives it: members by Matrix id,
 * and who each is. */
interface ChatRoomDetail extends ChatRoom {
  members: { id: string; state: string | null }[];
  people: Record<string, { name?: string; email?: string }>;
}

/** A room one is in, with the addresses of its members. */
interface SharedRoom {
  id: string;
  name: string;
  channel: boolean;
  emails: string[];
  joined: number;
}

/** A file or folder someone shares with one (GET /drive/shared): its
 * owner is their name. */
interface SharedFile {
  id: string;
  kind: string;
  name: string;
  mime: string | null;
  owner: string | null;
  modifiedAt: number;
}

type Filter = "everyone" | "groups" | "contacts";

interface Draft {
  id: string | null;
  name: string;
  email: string;
  phone: string;
  org: string;
  title: string;
  note: string;
}

/** Rooms looked into for "Rooms you share", at most. */
const ROOMS_LOOKED_AT = 30;
const DAY = 86_400_000;

function initials(name: string): string {
  const words = name.replace(/[^\p{L}\p{N} ]/gu, " ").split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] ?? "?") + (words.length > 1 ? (words[words.length - 1]?.[0] ?? "") : "")).toUpperCase();
}

function tone(text: string): string {
  let h = 0;
  for (const c of text) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `tone${h % 6}`;
}

/** The time now in a time zone, 24-hour; empty when there is none (or
 * the browser does not know it). */
function clock(zone: string, now: number, lang: string): string {
  if (!zone) return "";
  try {
    return new Intl.DateTimeFormat(lang, { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: zone }).format(now);
  } catch {
    return "";
  }
}

/** The city a time zone is named after: "Europe/Warsaw" is Warsaw. */
function city(zone: string): string {
  return (zone.split("/").pop() ?? zone).replace(/_/g, " ");
}

@customElement("ortus-people-app")
export class OrtusPeopleApp extends LitElement {
  static override styles = [
    controls,
    css`
      :host {
        display: block;
        color: var(--ortus-text);
      }
      .page {
        display: flex;
        flex-wrap: wrap;
        gap: 24px;
        align-items: flex-start;
        padding-block: 28px 40px;
        padding-inline: 32px;
        box-sizing: border-box;
      }
      .pane {
        flex: 999 1 520px;
        min-inline-size: 0;
        display: flex;
        flex-direction: column;
        gap: 18px;
      }
      .stack {
        display: flex;
        flex-direction: column;
        gap: 18px;
        min-inline-size: 0;
      }
      .head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 12px;
      }
      h1 {
        margin: 0;
        font-size: 30px;
        font-weight: 600;
        letter-spacing: -0.02em;
      }
      .sub {
        font-size: 14px;
        color: var(--ortus-text-3);
      }
      .head .new {
        margin-inline-start: auto;
        font-size: 14px;
      }
      .tools {
        display: flex;
        flex-wrap: wrap;
        gap: 12px;
        align-items: center;
      }
      .search {
        flex: 1 1 260px;
        min-inline-size: 0;
        inline-size: auto;
        block-size: 44px;
        padding-inline: 14px;
        border-radius: 10px;
        border: 1px solid var(--ortus-line-input);
        background: var(--ortus-field);
        font-size: 15px;
      }
      .filter {
        display: flex;
        padding: 3px;
        border-radius: 10px;
        border: 1px solid var(--ortus-line);
        background: var(--ortus-surface);
      }
      .filter button {
        block-size: 38px;
        padding-inline: 14px;
        border-radius: 8px;
        border: 0;
        background: transparent;
        color: var(--ortus-text-3);
        font: inherit;
        font-size: 14px;
        font-weight: 500;
        cursor: pointer;
        transition:
          background calc(120ms * var(--ortus-motion, 1)),
          color calc(120ms * var(--ortus-motion, 1));
      }
      .filter button[aria-pressed="true"] {
        background: var(--ortus-hover);
        color: var(--ortus-text);
      }
      .filter button:focus-visible,
      .card:focus-visible,
      .who:focus-visible {
        outline: 2px solid var(--ortus-accent);
        outline-offset: 2px;
      }
      .cards {
        margin: 0;
        padding: 0;
        list-style: none;
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
        gap: 12px;
      }
      .card {
        display: flex;
        gap: 12px;
        align-items: center;
        inline-size: 100%;
        min-block-size: 78px;
        box-sizing: border-box;
        padding: 16px;
        border-radius: 14px;
        border: 1px solid var(--ortus-line);
        background: var(--ortus-surface);
        color: inherit;
        font: inherit;
        text-align: start;
        transition: border-color calc(120ms * var(--ortus-motion, 1));
      }
      button.card {
        cursor: pointer;
      }
      button.card:hover {
        border-color: var(--ortus-line-strong);
      }
      .card[aria-current="true"] {
        background: var(--ortus-current);
        border-color: color-mix(in srgb, var(--ortus-accent) 45%, var(--ortus-line));
      }
      .text {
        display: grid;
        gap: 2px;
        min-inline-size: 0;
      }
      .text strong {
        font-size: 15px;
        font-weight: 500;
      }
      .text strong,
      .text small {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .text small {
        font-size: 13px;
        color: var(--ortus-text-3);
      }
      .avatar {
        flex: none;
        display: grid;
        place-items: center;
        inline-size: 44px;
        block-size: 44px;
        border-radius: 50%;
        font-size: 14px;
        font-weight: 600;
        background: var(--avatar-bg);
        color: var(--avatar-fg);
      }
      .tone0 {
        --avatar-bg: #2b3352;
        --avatar-fg: #dfe5ff;
      }
      .tone1 {
        --avatar-bg: #16302d;
        --avatar-fg: #a6efe7;
      }
      .tone2 {
        --avatar-bg: #3a2a1c;
        --avatar-fg: #ffd2a8;
      }
      .tone3 {
        --avatar-bg: #2d1f3a;
        --avatar-fg: #e3c8ff;
      }
      .tone4 {
        --avatar-bg: #1c2a3f;
        --avatar-fg: #b8d0ff;
      }
      .tone5 {
        --avatar-bg: #262a36;
        --avatar-fg: #c3c8d4;
      }
      /* A contact: the card opens it to change, and mail is beside it. */
      .contact {
        padding: 0;
        padding-inline-end: 12px;
      }
      .who {
        flex: 1;
        display: flex;
        gap: 12px;
        align-items: center;
        min-inline-size: 0;
        align-self: stretch;
        padding: 16px;
        padding-inline-end: 0;
        border: 0;
        border-radius: 14px;
        background: none;
        color: inherit;
        font: inherit;
        text-align: start;
        cursor: pointer;
      }
      .small {
        block-size: 32px;
        padding-inline: 12px;
        font-size: 13px;
      }
      .grouphead {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 12px;
      }
      .grouphead h2 {
        margin: 0;
        font-size: 20px;
        font-weight: 600;
      }
      .back {
        gap: 6px;
        font-size: 14px;
      }
      .empty {
        margin: 0;
        padding: 48px 24px;
        border-radius: 14px;
        border: 1px dashed var(--ortus-line-strong);
        text-align: center;
        color: var(--ortus-text-2);
      }
      /* The profile beside the list. */
      .profile {
        flex: 1 1 340px;
        min-inline-size: 0;
        box-sizing: border-box;
        display: flex;
        flex-direction: column;
        gap: 16px;
        padding: 22px;
        border-radius: 16px;
        border: 1px solid var(--ortus-line);
        background: var(--ortus-surface);
      }
      .top {
        display: flex;
        gap: 14px;
        align-items: center;
        min-inline-size: 0;
      }
      .top .avatar {
        inline-size: 64px;
        block-size: 64px;
        font-size: 20px;
      }
      .top h2 {
        margin: 0;
        font-size: 20px;
        font-weight: 600;
        overflow-wrap: anywhere;
      }
      .top .title {
        display: block;
        font-size: 14px;
        color: var(--ortus-text-2);
      }
      .top .where {
        display: block;
        font-size: 13px;
        color: var(--ortus-teal);
      }
      .acts {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
      }
      .acts .button {
        block-size: 44px;
        font-size: 14px;
      }
      dl {
        margin: 0;
        display: grid;
        grid-template-columns: max-content minmax(0, 1fr);
        gap: 8px 16px;
        font-size: 14px;
      }
      dt {
        color: var(--ortus-text-3);
      }
      dd {
        margin: 0;
        overflow-wrap: anywhere;
      }
      dd a {
        display: inline-flex;
        align-items: center;
        min-block-size: 24px;
        color: var(--ortus-accent);
      }
      .shared {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      h3 {
        margin: 0;
        margin-block-end: 4px;
        font-size: 12px;
        font-weight: 600;
        color: var(--ortus-text-3);
        text-transform: uppercase;
        letter-spacing: 0.06em;
      }
      .shared a {
        display: flex;
        align-items: center;
        gap: 6px;
        min-block-size: 28px;
        font-size: 14px;
        color: var(--ortus-text);
        text-decoration: none;
      }
      .shared a:hover strong {
        text-decoration: underline;
      }
      .shared strong {
        font-weight: 400;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .shared a span {
        flex: none;
        color: var(--ortus-text-3);
      }
      dialog {
        inline-size: min(520px, 92vw);
        max-inline-size: calc(100vw - 16px);
        box-sizing: border-box;
        padding: 0;
        border-radius: 18px;
        border: 1px solid var(--ortus-line-strong);
        background: var(--ortus-surface);
        color: var(--ortus-text);
      }
      dialog::backdrop {
        background: rgb(0 0 0 / 0.55);
      }
      form {
        display: grid;
        gap: 14px;
        padding: 24px;
      }
      form h2 {
        margin: 0;
        font-size: 20px;
      }
      label {
        display: grid;
        gap: 6px;
        font-size: 13px;
        color: var(--ortus-text-2);
      }
      .row {
        display: flex;
        gap: 10px;
        justify-content: flex-end;
      }
      .row .start {
        margin-inline-end: auto;
      }
      .error {
        margin: 0;
        color: var(--ortus-red);
        font-size: 14px;
      }
      /* A phone: the list, then a profile in its place with a way back;
         every target 44px tall. */
      @media (max-width: 720px) {
        .page {
          gap: 12px;
          padding-block: 12px 24px;
          padding-inline: 12px;
        }
        .page.open .pane {
          display: none;
        }
        .pane {
          gap: 12px;
        }
        h1 {
          font-size: 24px;
        }
        .button,
        .small {
          min-block-size: 44px;
          block-size: 44px;
        }
        .filter {
          inline-size: 100%;
          box-sizing: border-box;
        }
        .filter button {
          flex: 1;
          block-size: 44px;
          padding-inline: 8px;
        }
        .cards {
          grid-template-columns: minmax(0, 1fr);
          gap: 8px;
        }
        .card {
          min-block-size: 64px;
          padding: 10px 12px;
        }
        .contact {
          padding: 0;
          padding-inline-end: 10px;
        }
        .who {
          padding: 10px 12px;
          padding-inline-end: 0;
        }
        .profile {
          flex-basis: 100%;
          padding: 16px;
        }
        .shared a,
        dd a {
          min-block-size: 44px;
        }
        dl {
          align-items: center;
          row-gap: 4px;
        }
        form {
          padding: 16px;
        }
      }
    `,
  ];

  private readonly localize = new LocalizeController(this);
  private readonly phone = window.matchMedia("(max-width: 720px)");
  @state() private filter: Filter = "everyone";
  @state() private q = "";
  @state() private colleagues: Colleague[] = [];
  @state() private total = 0;
  @state() private organisation = "";
  @state() private groupList: GroupInfo[] = [];
  @state() private group: GroupInfo | null = null;
  @state() private contactList: Contact[] = [];
  /** The person whose profile is open, by address. */
  @state() private chosen = "";
  @state() private narrow = false;
  @state() private now = Date.now();
  /** The apps installed (null: not known yet). */
  @state() private apps: Set<string> | null = null;
  @state() private rooms: SharedRoom[] | null = null;
  @state() private files: SharedFile[] | null = null;
  @state() private draft: Draft | null = null;
  @state() private error = "";
  @state() private failed = "";
  @state() private busy = false;
  private myEmail = "";
  private searchTimer = 0;
  private clockTimer = 0;
  @query("dialog") private dialog!: HTMLDialogElement;

  override connectedCallback(): void {
    super.connectedCallback();
    const p = new URLSearchParams(location.search);
    const s = p.get("section");
    if (s === "groups" || s === "contacts") this.filter = s;
    this.chosen = (p.get("person") ?? "").toLowerCase();
    this.narrow = this.phone.matches;
    this.phone.addEventListener("change", this.onPhone);
    this.clockTimer = window.setInterval(() => (this.now = Date.now()), 30_000);
    void this.start();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.clearInterval(this.clockTimer);
    this.phone.removeEventListener("change", this.onPhone);
  }

  private readonly onPhone = () => {
    this.narrow = this.phone.matches;
    this.keepChosen();
  };

  /** What does not change while one looks: one's address, the
   * organisation's name and the apps installed; then the lists. */
  private async start(): Promise<void> {
    const [mine, site, apps] = await Promise.all([
      me().catch(() => null),
      call<{ name: string }>("GET", "/site").catch(() => null),
      call<{ apps: { id: string }[] }>("GET", "/apps").catch(() => null),
    ]);
    this.myEmail = mine?.email.toLowerCase() ?? "";
    this.organisation = site?.name ?? "";
    this.apps = new Set(apps?.apps.map((a) => a.id) ?? []);
    await this.load();
    void this.loadShared();
  }

  private async load(): Promise<void> {
    try {
      const q = encodeURIComponent(this.q.trim());
      const [dir, groups, mine] = await Promise.all([
        call<{ people: Colleague[]; total: number }>("GET", `/people/directory?q=${q}${this.group ? `&group=${encodeURIComponent(this.group.id)}` : ""}`),
        call<{ groups: GroupInfo[] }>("GET", "/people/groups"),
        call<{ contacts: Contact[]; total: number }>("GET", `/people/contacts?q=${q}`),
      ]);
      this.colleagues = dir.people;
      this.total = dir.total;
      this.groupList = groups.groups;
      this.contactList = mine.contacts;
      this.error = "";
      this.keepChosen();
    } catch (e) {
      this.error = e instanceof ApiError ? e.message : String(e);
    }
  }

  /** On a wide screen a profile is always open: the one chosen while it
   * is in the list, else the first. On a phone only one tapped. */
  private keepChosen(): void {
    if (this.colleagues.some((c) => c.email.toLowerCase() === this.chosen)) return;
    if (this.narrow) this.chosen = "";
    else this.chosen = this.colleagues[0]?.email.toLowerCase() ?? "";
  }

  /** Rooms one is in and files shared with one, for the profiles: once,
   * from Chat and Drive when they are installed. */
  private async loadShared(): Promise<void> {
    if (this.apps?.has("chat")) {
      try {
        const listed = (await call<{ rooms: ChatRoom[] }>("GET", "/chat/rooms")).rooms;
        const open = listed.filter((r) => r.state === "join" && r.kind !== "direct").slice(0, ROOMS_LOOKED_AT);
        const details = await Promise.all(open.map((r) => call<ChatRoomDetail>("GET", `/chat/rooms/${encodeURIComponent(r.id)}`).catch(() => null)));
        this.rooms = details
          .filter((d): d is ChatRoomDetail => !!d)
          .map((d) => ({
            id: d.id,
            name: d.name ?? "",
            channel: d.kind === "channel",
            emails: Object.values(d.people ?? {})
              .map((p) => p.email?.toLowerCase() ?? "")
              .filter(Boolean),
            joined: d.members.filter((m) => m.state === "join").length,
          }));
      } catch {
        this.rooms = [];
      }
    }
    if (this.apps?.has("drive")) {
      try {
        this.files = (await call<{ items: SharedFile[] }>("GET", "/drive/shared")).items;
      } catch {
        this.files = [];
      }
    }
  }

  private show(filter: Filter): void {
    this.filter = filter;
    this.group = null;
    const url = new URL(location.href);
    url.searchParams.set("section", filter);
    history.replaceState(history.state, "", url);
    void this.load();
  }

  private search(value: string): void {
    this.q = value;
    window.clearTimeout(this.searchTimer);
    this.searchTimer = window.setTimeout(() => void this.load(), 200);
  }

  private openGroup(g: GroupInfo): void {
    this.group = g;
    void this.load();
  }

  private closeGroup(): void {
    this.group = null;
    void this.load();
  }

  private choose(c: Colleague | null): void {
    const before = this.chosen;
    this.chosen = c?.email.toLowerCase() ?? "";
    this.failed = "";
    const url = new URL(location.href);
    if (c) url.searchParams.set("person", c.email);
    else url.searchParams.delete("person");
    history.replaceState(history.state, "", url);
    // On a phone the profile takes the list's place: focus goes to it, and
    // back to the person's card on the way back.
    if (this.narrow) {
      void this.updateComplete.then(() => {
        if (c) this.renderRoot.querySelector<HTMLElement>(".profile h2")?.focus();
        else this.renderRoot.querySelector<HTMLElement>(`.card[data-email="${CSS.escape(before)}"]`)?.focus();
      });
    }
  }

  /** A direct message with the person (Chat makes it once per pair), then
   * Chat, or its call, opens on it. */
  private async direct(c: Colleague, then: "chat" | "calls"): Promise<void> {
    this.busy = true;
    this.failed = "";
    try {
      const room = await call<{ id: string }>("POST", "/chat/rooms", { kind: "direct", members: [c.email] });
      location.assign(`/${then}?room=${encodeURIComponent(room.id)}`);
    } catch (e) {
      this.failed = e instanceof ApiError ? e.message : t(this.localize, "couldNotMessage");
    } finally {
      this.busy = false;
    }
  }

  private edit(c: Contact | null): void {
    this.error = "";
    this.draft = c ? { id: c.id, name: c.name, email: c.emails[0] ?? "", phone: c.phones[0] ?? "", org: c.org, title: c.title, note: c.note } : { id: null, name: "", email: "", phone: "", org: "", title: "", note: "" };
    void this.updateComplete.then(() => {
      this.dialog.showModal();
      this.dialog.querySelector<HTMLInputElement>("input")?.focus();
    });
  }

  private set(field: keyof Draft, value: string): void {
    if (this.draft) this.draft = { ...this.draft, [field]: value };
  }

  private async save(e: Event): Promise<void> {
    e.preventDefault();
    const d = this.draft;
    if (!d) return;
    this.busy = true;
    this.error = "";
    try {
      const body = { name: d.name, email: d.email, phone: d.phone, org: d.org, title: d.title, note: d.note };
      if (d.id) await call("PUT", `/people/contacts/${encodeURIComponent(d.id)}`, body);
      else await call("POST", "/people/contacts", body);
      this.dialog.close();
      if (this.filter !== "contacts") this.show("contacts");
      else await this.load();
    } catch (err) {
      this.error = err instanceof ApiError ? err.message : t(this.localize, "couldNotSave");
    } finally {
      this.busy = false;
    }
  }

  private async removeContact(): Promise<void> {
    const d = this.draft;
    if (!d?.id) return;
    this.busy = true;
    try {
      await call("DELETE", `/people/contacts/${encodeURIComponent(d.id)}`);
      this.dialog.close();
      await this.load();
    } catch (err) {
      this.error = err instanceof ApiError ? err.message : t(this.localize, "couldNotSave");
    } finally {
      this.busy = false;
    }
  }

  private mailTo(email: string, text = t(this.localize, "mail"), cls = "button small") {
    return html`<a class=${cls} href="/mail/compose?to=${encodeURIComponent(email)}" aria-label=${t(this.localize, "mailTo", { who: email })}>${text}</a>`;
  }

  private backButton(onBack: () => void) {
    return html`<button class="button back" @click=${onBack}><span aria-hidden="true">${document.dir === "rtl" ? "›" : "‹"}</span>${t(this.localize, "back")}</button>`;
  }

  /** The person's local time, and where they are: "14:52 in Kraków". */
  private where(c: Colleague): string {
    const time = clock(c.time_zone, this.now, this.localize.lang);
    if (!time) return c.place;
    return t(this.localize, "localTimeIn", { time, place: c.place || city(c.time_zone) });
  }

  private get person(): Colleague | null {
    if (this.filter === "contacts" || (this.filter === "groups" && !this.group)) return null;
    return this.colleagues.find((c) => c.email.toLowerCase() === this.chosen) ?? null;
  }

  override render() {
    const filters: [Filter, string][] = [
      ["everyone", t(this.localize, "everyone")],
      ["groups", t(this.localize, "groupsFilter")],
      ["contacts", t(this.localize, "contactsFilter")],
    ];
    const count = t(this.localize, "peopleCount", { count: this.total });
    const person = this.person;
    return html`<div class="page ${this.narrow && person ? "open" : ""}">
        <section class="pane" aria-labelledby="people-title">
          <div class="head">
            <h1 id="people-title">${t(this.localize, "people")}</h1>
            <span class="sub">${this.organisation ? `${this.organisation} · ${count}` : count}</span>
            <button class="button new" @click=${() => this.edit(null)}>${t(this.localize, "newContact")}</button>
          </div>
          <div class="tools">
            <input class="input search" type="search" .value=${this.q} placeholder=${t(this.localize, "searchHint")} aria-label=${t(this.localize, "searchPeople")} @input=${(e: Event) => this.search((e.target as HTMLInputElement).value)} />
            <div class="filter" role="group" aria-label=${t(this.localize, "show")}>
              ${filters.map(([id, name]) => html`<button type="button" aria-pressed=${this.filter === id ? "true" : "false"} @click=${() => this.show(id)}>${name}</button>`)}
            </div>
          </div>
          ${this.error && !this.draft ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
          ${this.filter === "contacts" ? this.renderContacts() : this.filter === "groups" && !this.group ? this.renderGroups() : this.renderPeople()}
        </section>
        ${person ? this.renderProfile(person) : nothing}
      </div>
      ${this.renderDialog()}`;
  }

  private renderPeople() {
    const g = this.group;
    const label = g ? g.name : t(this.localize, "everyone");
    const list = this.colleagues.length
      ? html`<ul class="cards" aria-label=${label}>
          ${repeat(
            this.colleagues,
            (c) => c.email,
            (c) => {
              const time = clock(c.time_zone, this.now, this.localize.lang);
              const line = [c.title, time || c.place].filter(Boolean).join(" · ") || c.email;
              const on = c.email.toLowerCase() === this.chosen;
              return html`<li>
                <button class="card" data-email=${c.email.toLowerCase()} aria-current=${on ? "true" : "false"} @click=${() => this.choose(c)}>
                  <ortus-avatar class="avatar ${tone(c.name || c.email)}" aria-hidden="true" .size=${44} .radius=${22} .name=${c.name || c.email} .user=${c.id ?? ""}></ortus-avatar>
                  <span class="text"><strong dir="auto">${c.name || c.email}</strong><small dir="auto">${line}</small></span>
                </button>
              </li>`;
            },
          )}
        </ul>`
      : html`<p class="empty" role="status">${t(this.localize, "noPeople")}</p>`;
    if (!g) return list;
    return html`<section class="stack" aria-labelledby="group-title">
      <div class="grouphead">
        ${this.backButton(() => this.closeGroup())}
        <h2 id="group-title" dir="auto">${g.name}</h2>
        <span class="sub">${t(this.localize, "members", { count: g.members })}</span>
      </div>
      ${list}
    </section>`;
  }

  private renderGroups() {
    return this.groupList.length
      ? html`<ul class="cards" aria-label=${t(this.localize, "groupsFilter")}>
          ${this.groupList.map(
            (g) => html`<li>
              <button class="card" @click=${() => this.openGroup(g)}>
                <span class="avatar ${tone(g.name)}" aria-hidden="true">${initials(g.name)}</span>
                <span class="text"><strong dir="auto">${g.name}</strong><small>${t(this.localize, "members", { count: g.members })}</small></span>
              </button>
            </li>`,
          )}
        </ul>`
      : html`<p class="empty" role="status">${t(this.localize, "noGroups")}</p>`;
  }

  private renderContacts() {
    return this.contactList.length
      ? html`<ul class="cards" aria-label=${t(this.localize, "contactsFilter")}>
          ${repeat(
            this.contactList,
            (c) => c.id,
            (c) => html`<li class="card contact">
              <button class="who" @click=${() => this.edit(c)} aria-label=${t(this.localize, "editContactOf", { who: c.name })}>
                <ortus-avatar class="avatar ${tone(c.name)}" aria-hidden="true" .size=${44} .radius=${22} .name=${c.name} .email=${c.emails?.[0] ?? ""}></ortus-avatar>
                <span class="text"
                  ><strong dir="auto">${c.name}</strong><small dir="auto">${[c.title, c.org].filter(Boolean).join(" · ") || c.emails[0] || ""}</small>${c.phones[0] ? html`<small dir="ltr">${c.phones[0]}</small>` : nothing}</span
                >
              </button>
              ${c.emails[0] ? this.mailTo(c.emails[0]) : nothing}
            </li>`,
          )}
        </ul>`
      : html`<p class="empty" role="status">${this.q ? t(this.localize, "noPeople") : t(this.localize, "peopleEmpty")}</p>`;
  }

  private renderProfile(c: Colleague) {
    const email = c.email.toLowerCase();
    const self = email === this.myEmail;
    const apps = this.apps ?? new Set<string>();
    const where = this.where(c);
    const time = clock(c.time_zone, this.now, this.localize.lang);
    const rooms = apps.has("chat") ? (this.rooms ?? []).filter((r) => r.emails.includes(email)) : [];
    const files = apps.has("drive") && c.name ? (this.files ?? []).filter((f) => f.owner === c.name) : [];
    return html`<aside class="profile" aria-labelledby="person-name">
      ${this.narrow ? html`<div>${this.backButton(() => this.choose(null))}</div>` : nothing}
      <div class="top">
        <ortus-avatar class="avatar ${tone(c.name || c.email)}" aria-hidden="true" .size=${64} .radius=${32} .name=${c.name || c.email} .user=${c.id ?? ""}></ortus-avatar>
        <span>
          <h2 id="person-name" tabindex="-1" dir="auto">${c.name || c.email}</h2>
          ${c.title ? html`<span class="title" dir="auto">${c.title}</span>` : nothing} ${where ? html`<span class="where" dir="auto">${where}</span>` : nothing}
        </span>
      </div>
      ${self
        ? nothing
        : html`<div class="acts">
            ${apps.has("chat") ? html`<button class="button primary" ?disabled=${this.busy} @click=${() => this.direct(c, "chat")}>${t(this.localize, "message")}</button>` : nothing}
            ${apps.has("chat") && apps.has("calls") ? html`<button class="button" ?disabled=${this.busy} @click=${() => this.direct(c, "calls")}>${t(this.localize, "callPerson")}</button>` : nothing}
            <a class="button" href="/calendar?new=1&with=${encodeURIComponent(c.email)}">${t(this.localize, "schedule")}</a>
          </div>`}
      ${this.failed ? html`<p class="error" role="alert">${this.failed}</p>` : nothing}
      <dl>
        <dt>${t(this.localize, "email")}</dt>
        <dd>${this.mailTo(c.email, c.email, "")}</dd>
        ${c.phone
          ? html`<dt>${t(this.localize, "phone")}</dt>
              <dd><a href="tel:${c.phone.replace(/[^\d+]/g, "")}" dir="ltr">${c.phone}</a></dd>`
          : nothing}
        ${c.groups.length
          ? html`<dt>${t(this.localize, "groupsFilter")}</dt>
              <dd dir="auto">${c.groups.join(", ")}</dd>`
          : nothing}
        ${time
          ? html`<dt>${t(this.localize, "localTime")}</dt>
              <dd>${time} · <span dir="ltr">${c.time_zone.replace(/_/g, " ")}</span></dd>`
          : nothing}
      </dl>
      ${rooms.length
        ? html`<section class="shared" aria-labelledby="rooms-shared">
            <h3 id="rooms-shared">${t(this.localize, "roomsShared")}</h3>
            ${rooms.map(
              (r) => html`<a href="/chat?room=${encodeURIComponent(r.id)}"><strong dir="auto">${r.channel ? "#" : ""}${r.name}</strong><span>· ${t(this.localize, "peopleCount", { count: r.joined })}</span></a>`,
            )}
          </section>`
        : nothing}
      ${files.length
        ? html`<section class="shared" aria-labelledby="files-shared">
            <h3 id="files-shared">${t(this.localize, "filesShared")}</h3>
            ${files.slice(0, 8).map((f) => html`<a href=${this.fileLink(f)}><strong dir="auto">${f.name}</strong><span>· ${this.sharedAgo(f.modifiedAt)}</span></a>`)}
          </section>`
        : nothing}
    </aside>`;
  }

  private fileLink(f: SharedFile): string {
    const id = encodeURIComponent(f.id);
    if (f.mime === "application/vnd.ortus.doc") return `/docs?doc=${id}`;
    if (f.kind === "folder") return `/drive?folder=${id}`;
    return `/drive?file=${id}`;
  }

  /** "today", "yesterday", "3 days ago", then the date. */
  private sharedAgo(at: number): string {
    const day = (ms: number) => {
      const d = new Date(ms);
      return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
    };
    const days = Math.round((day(this.now) - day(at)) / DAY);
    if (days >= 0 && days < 7) return new Intl.RelativeTimeFormat(this.localize.lang, { numeric: "auto" }).format(-days, "day");
    return this.localize.date(at, { day: "numeric", month: "short" });
  }

  private renderDialog() {
    const d = this.draft;
    const field = (key: keyof Draft, label: string, type = "text") =>
      html`<label>${label}<input class="input" type=${type} .value=${d?.[key] ?? ""} ?required=${key === "name"} @input=${(e: Event) => this.set(key, (e.target as HTMLInputElement).value)} /></label>`;
    return html`<dialog aria-label=${d?.id ? t(this.localize, "editContact") : t(this.localize, "newContact")} @close=${() => ((this.draft = null), (this.error = ""))}>
      ${d
        ? html`<form @submit=${this.save}>
            <h2>${d.id ? t(this.localize, "editContact") : t(this.localize, "newContact")}</h2>
            ${field("name", t(this.localize, "contactName"))} ${field("email", t(this.localize, "email"), "email")} ${field("phone", t(this.localize, "phone"), "tel")} ${field("org", t(this.localize, "org"))} ${field("title", t(this.localize, "jobTitle"))}
            <label>${t(this.localize, "note")}<textarea class="input" rows="3" .value=${d.note} @input=${(e: Event) => this.set("note", (e.target as HTMLTextAreaElement).value)}></textarea></label>
            ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
            <div class="row">
              ${d.id ? html`<button type="button" class="button start" ?disabled=${this.busy} @click=${this.removeContact}>${t(this.localize, "delete")}</button>` : nothing}
              <button type="button" class="button" @click=${() => this.dialog.close()}>${t(this.localize, "cancel")}</button>
              <button class="button primary" ?disabled=${this.busy}>${t(this.localize, "save")}</button>
            </div>
          </form>`
        : nothing}
    </dialog>`;
  }
}
