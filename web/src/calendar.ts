// The calendar (boards Calendar, CalendarWeek and EventNew): the day as a
// calm timeline with its free gaps and the time now, the seven-day week,
// the month, one's calendars on the side, and the event editor with its
// kind, people as chips, times that work across the next days, a call and
// a reminder. Events are coloured by kind; the calendar's own colour is a
// thin edge on each.
import {
  ApiError,
  LitElement,
  LocalizeController,
  call,
  controls,
  css,
  customElement,
  html,
  me,
  nothing,
  query,
  repeat,
  state,
  type Me,
  type PropertyValues,
} from "ortus-kit";
import { t } from "./i18n.js";
import type { CalendarKey } from "./locales/en.js";

const DAY = 86_400_000;
const H = 3_600_000;
const HOUR_PX = 64;
const FIRST_HOUR = 8;
/** The working day: where free gaps, times that work and the week's load are counted. */
const WORK_FROM = "08:00";
const WORK_TO = "18:00";
/** A free gap shorter than this is not worth a card. */
const MIN_GAP = 30 * 60_000;
/** Times that work: the days looked at (weekdays), and times shown for each. */
const FREE_DAYS = 5;
const FREE_PER_DAY = 2;
const ADDRESS = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
/** A time of day, 24-hour ("09:30"); the fields take it typed or from the half hours. */
const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const CLOCK = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`);

export interface CalendarInfo {
  id: string;
  name: string;
  color: string;
}

export interface Attendee {
  email: string;
  name: string | null;
  answer: string;
}

export type Kind = "meeting" | "focus" | "deadline" | "room";

export interface CalEvent {
  id: string;
  calendar: string;
  uid: string;
  summary: string;
  start: number;
  end: number;
  allDay: boolean;
  location: string;
  description: string;
  organizer: string | null;
  attendees: Attendee[];
  mine: boolean;
  answer: string | null;
  repeat: string;
  focus: boolean;
  /** meeting, focus, deadline or room (a place booked). */
  kind?: Kind;
  /** The event's own call ("/calls?room=…"), or null. */
  call?: string | null;
  /** Minutes before the start to remind, or null. */
  remind?: number | null;
  private: boolean;
}

/** A task of one's own with a due time (the tasks app). */
interface TaskDue {
  id: string;
  project: string;
  projectName?: string | null;
  title: string;
  dueAt: number | null;
  state: string;
}

/** A review waiting for one (the docs app). */
interface ReviewWaiting {
  id: string;
  name: string;
  by: string;
  steps: { user: string; state: string; dueAt: number | null }[];
}

/** Someone invited: an address, with a name when known. */
interface Person {
  email: string;
  name: string | null;
}

type View = "day" | "week" | "month";
type RowKind = Kind | "approval" | "free";

/** One line of the day's timeline. */
interface Row {
  key: string;
  kind: RowKind;
  start: number;
  end: number;
  allDay?: boolean;
  title: string;
  meta: string;
  event?: CalEvent;
  href?: string;
  join?: string | null;
  done?: boolean;
  declined?: boolean;
}

const KINDS: Kind[] = ["meeting", "focus", "deadline", "room"];
const KIND_KEYS: Record<Kind | "approval" | "call", CalendarKey> = {
  meeting: "kindMeeting",
  focus: "kindFocus",
  deadline: "kindDeadline",
  room: "kindRoom",
  approval: "kindApproval",
  call: "kindCall",
};
const REPEATS = ["none", "daily", "weekdays", "weekly", "monthly"] as const;
const REPEAT_KEYS: Record<(typeof REPEATS)[number], CalendarKey> = {
  none: "repeatNone",
  daily: "repeatDaily",
  weekdays: "repeatWeekdays",
  weekly: "repeatWeekly",
  monthly: "repeatMonthly",
};
/** Reminders offered, in minutes before (null: none). */
const REMINDS: (number | null)[] = [null, 0, 5, 15, 30, 60, 1440];
const ANSWER_KEYS: Record<string, CalendarKey> = {
  ACCEPTED: "answerAccepted",
  TENTATIVE: "answerTentative",
  DECLINED: "answerDeclined",
  "NEEDS-ACTION": "answerWaiting",
};

function lang(): string {
  return document.documentElement.lang || "en";
}

function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function addDays(ms: number, n: number): number {
  const d = new Date(ms);
  d.setDate(d.getDate() + n);
  return d.getTime();
}

/** Monday of the week of `ms`. */
function monday(ms: number): number {
  const d = new Date(startOfDay(ms));
  return addDays(d.getTime(), -((d.getDay() + 6) % 7));
}

function startOfMonth(ms: number): number {
  const d = new Date(startOfDay(ms));
  d.setDate(1);
  return d.getTime();
}

function addMonths(ms: number, n: number): number {
  const d = new Date(startOfMonth(ms));
  d.setMonth(d.getMonth() + n);
  return d.getTime();
}

function fmt(ms: number, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(lang(), options).format(new Date(ms));
}

function hm(ms: number): string {
  return fmt(ms, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

/** A length of time: "2 hr 15 min" (short) or "2 hours, 15 minutes" (long), in the page's language. */
function span(ms: number, display: "short" | "long" = "short"): string {
  const total = Math.max(0, Math.round(ms / 60_000));
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  const unit = (n: number, u: "hour" | "minute") =>
    new Intl.NumberFormat(lang(), { style: "unit", unit: u, unitDisplay: display }).format(n);
  if (!hours) return unit(minutes, "minute");
  if (!minutes) return unit(hours, "hour");
  return `${unit(hours, "hour")} ${unit(minutes, "minute")}`;
}

/** For <input type=date> and <input type=time>, in local time. */
function dateValue(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function timeValue(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function fromInputs(date: string, time: string): number {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = (time || "00:00").split(":").map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1, hh ?? 0, mm ?? 0).getTime();
}

/** The working day of `day` (its midnight): [from, to]. */
function workday(day: number): [number, number] {
  const date = dateValue(day);
  return [fromInputs(date, WORK_FROM), fromInputs(date, WORK_TO)];
}

function nextHalfHour(now: number): number {
  const step = 30 * 60_000;
  return Math.ceil((now + 1) / step) * step;
}

/** The kind of an event, from servers that only knew focus too. */
function kindOf(e: CalEvent): Kind {
  return e.kind && KINDS.includes(e.kind) ? e.kind : e.focus ? "focus" : "meeting";
}

/** A call to join: the event's own, or an Ortus call given as the place. */
function joinOf(e: CalEvent): string | null {
  if (e.call) return e.call;
  const place = e.location.trim();
  return place.startsWith("/calls") ? place : null;
}

/** Times taken, merged and in order. */
function merged(spans: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const [a, b] of spans.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** The free stretches between `from` and `to` around the busy ones. */
function gaps(busy: [number, number][], from: number, to: number): [number, number][] {
  const out: [number, number][] = [];
  let at = from;
  for (const [a, b] of merged(busy)) {
    if (b <= at) continue;
    if (a >= to) break;
    if (a > at) out.push([at, a]);
    at = Math.max(at, b);
  }
  if (at < to) out.push([at, to]);
  return out;
}

interface Draft {
  id: string | null;
  calendar: string;
  summary: string;
  date: string;
  startTime: string;
  endTime: string;
  allDay: boolean;
  location: string;
  description: string;
  people: Person[];
  repeat: string;
  kind: Kind;
  private: boolean;
  call: boolean;
  remind: number | null;
}

@customElement("ortus-calendar-week")
export class OrtusCalendarWeek extends LitElement {
  static override styles = [
    controls,
    css`
      :host {
        display: grid;
        grid-template-rows: auto 1fr;
        block-size: var(--ortus-screen, 100vh);
        box-sizing: border-box;
        color: var(--ortus-text);
        font-family: var(--ortus-font, inherit);
      }
      .sr {
        position: absolute;
        inline-size: 1px;
        block-size: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }
      /* Each kind's colour: meetings and calls accent, focus lime,
         deadlines and approvals orange, rooms teal. */
      [data-kind] {
        --k: var(--ortus-accent);
      }
      [data-kind="focus"] {
        --k: var(--ortus-lime);
      }
      [data-kind="deadline"],
      [data-kind="approval"] {
        --k: var(--ortus-orange);
      }
      [data-kind="room"] {
        --k: var(--ortus-teal);
      }
      /* Previous, Today and next stay together when the header wraps. */
      .steps {
        display: flex;
        gap: 8px;
        align-items: center;
      }
      header.top {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 12px;
        padding-block: 24px 16px;
        padding-inline: 32px;
      }
      .range {
        margin: 0;
        font-size: 26px;
        font-weight: 600;
        letter-spacing: -0.02em;
      }
      .range.day {
        font-size: 30px;
      }
      .summary {
        font-size: 14px;
        color: var(--ortus-text-3);
      }
      .segment {
        display: inline-flex;
        padding: 3px;
        border-radius: 10px;
        border: 1px solid var(--ortus-line);
        background: var(--ortus-surface);
      }
      .segment button {
        margin: 0;
        block-size: 34px;
        padding-inline: 14px;
        border: 0;
        border-radius: 8px;
        background: transparent;
        color: var(--ortus-text-3);
        font: inherit;
        font-size: 14px;
        font-weight: 500;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        transition: background calc(120ms * var(--ortus-motion, 1));
      }
      .segment button[aria-pressed="true"] {
        background: var(--ortus-hover);
        color: var(--ortus-text);
      }
      .segment button:focus-visible {
        outline: 2px solid var(--ortus-accent);
        outline-offset: 1px;
      }
      .spacer {
        flex: 1;
      }
      .nav {
        inline-size: 40px;
        block-size: 40px;
        padding: 0;
        color: var(--ortus-text-2);
      }
      kbd {
        margin-inline-start: 8px;
        font: 600 12px var(--ortus-mono, monospace);
        color: var(--ortus-text);
      }
      .body {
        display: grid;
        grid-template-columns: 220px minmax(0, 1fr);
        gap: 20px;
        padding-block: 8px 24px;
        padding-inline: 32px;
        min-block-size: 0;
      }
      .body.day {
        grid-template-columns: minmax(0, 1fr) 300px;
      }
      .body.day > aside.panel {
        display: none;
      }
      aside {
        display: flex;
        flex-direction: column;
        gap: 20px;
        min-block-size: 0;
        overflow-y: auto;
      }
      .new {
        flex: none;
        block-size: 44px;
        border-radius: 10px;
        border: 0;
        background: var(--ortus-accent);
        color: var(--ortus-bg);
        font: inherit;
        font-size: 14px;
        font-weight: 600;
        cursor: pointer;
      }
      .mini h2 {
        margin-block: 0 8px;
        margin-inline: 0;
        font-size: 14px;
        font-weight: 600;
      }
      h2.label,
      .cals legend {
        margin: 0;
        padding: 0;
        font-size: 12px;
        font-weight: 600;
        color: var(--ortus-text-3);
        text-transform: uppercase;
        letter-spacing: 0.06em;
      }
      .mini table {
        inline-size: 100%;
        border-collapse: collapse;
        font-size: 12px;
      }
      .mini th {
        font-weight: 500;
        color: var(--ortus-text-3);
        block-size: 22px;
      }
      .mini td {
        padding: 0;
        text-align: center;
      }
      .mini td button {
        inline-size: 26px;
        block-size: 26px;
        padding: 0;
        border: 0;
        border-radius: 6px;
        background: transparent;
        color: var(--ortus-text-2);
        font: inherit;
        cursor: pointer;
        margin-block: 2px;
      }
      .mini td button.shown {
        background: var(--ortus-current);
        color: var(--ortus-text);
      }
      .mini td button.today {
        background: var(--ortus-accent);
        color: var(--ortus-bg);
        font-weight: 600;
      }
      .cals {
        border: 0;
        margin: 0;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .cals legend {
        margin-block-end: 8px;
      }
      .cals label {
        display: flex;
        align-items: center;
        gap: 10px;
        min-block-size: 36px;
        margin: 0;
        font-size: 14px;
        color: var(--ortus-text);
        cursor: pointer;
      }
      .cals input {
        inline-size: 18px;
        block-size: 18px;
        margin: 0;
      }
      .load {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .load .bar {
        display: flex;
        gap: 4px;
        block-size: 8px;
      }
      .load .bar span {
        border-radius: 4px;
        min-inline-size: 4px;
      }
      .load .bar .meetings {
        background: var(--ortus-accent);
      }
      .load .bar .focus {
        background: var(--ortus-lime);
      }
      .load .bar .free {
        background: var(--ortus-line-strong);
      }
      .load p {
        margin: 0;
        font-size: 12px;
        color: var(--ortus-text-3);
      }
      .load .name {
        font-size: 13px;
        color: var(--ortus-text-2);
      }
      /* The week and the month. */
      .grid {
        position: relative;
        border-radius: 18px;
        border: 1px solid var(--ortus-line);
        background: var(--ortus-surface);
        overflow: hidden;
        display: grid;
        grid-template-rows: auto 1fr;
        min-block-size: 0;
      }
      .heads,
      .cols {
        display: grid;
        grid-template-columns: 56px repeat(var(--days), minmax(0, 1fr));
      }
      .heads > div {
        min-block-size: 48px;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        padding-block: 6px;
        padding-inline: 10px;
        box-sizing: border-box;
        border-block-end: 1px solid var(--ortus-line);
        border-inline-start: 1px solid var(--ortus-line);
        font-size: 13px;
        color: var(--ortus-text-3);
      }
      .heads > div:first-child {
        border-inline-start: 0;
      }
      .heads .day-name {
        display: inline-flex;
        gap: 4px;
        padding-block: 4px;
        padding-inline: 8px;
        border-radius: 8px;
      }
      .heads .today .day-name {
        background: var(--ortus-accent);
        color: var(--ortus-bg);
        font-weight: 600;
      }
      .heads .weekend {
        color: var(--ortus-text-3);
      }
      .alldays {
        display: flex;
        flex-direction: column;
        gap: 2px;
        inline-size: 100%;
      }
      .scroll:focus-visible {
        outline: 2px solid var(--ortus-accent, #8c9eff);
        outline-offset: -2px;
      }
      .scroll {
        overflow-y: auto;
        min-block-size: 0;
      }
      .hours {
        position: relative;
      }
      .hours div {
        block-size: ${HOUR_PX}px;
        box-sizing: border-box;
        padding-inline-start: 12px;
        padding-block-start: 6px;
        font-size: 12px;
        color: var(--ortus-text-3);
        border-block-end: 1px solid var(--ortus-line);
      }
      .col {
        position: relative;
        border-inline-start: 1px solid var(--ortus-line);
        background-image: repeating-linear-gradient(
          to bottom,
          transparent 0 ${HOUR_PX - 1}px,
          var(--ortus-line) ${HOUR_PX - 1}px ${HOUR_PX}px
        );
        block-size: ${HOUR_PX * 24}px;
        cursor: cell;
      }
      .col.today {
        background-color: color-mix(in srgb, var(--ortus-accent) 4%, transparent);
      }
      .ev {
        position: absolute;
        inset-inline: 3px;
        box-sizing: border-box;
        padding-block: 6px;
        padding-inline: 8px;
        border-radius: 10px;
        border: 1px solid color-mix(in srgb, var(--k) 40%, transparent);
        border-inline-start: 3px solid var(--c);
        background: color-mix(in srgb, var(--k) 14%, var(--ortus-surface));
        color: var(--ortus-text);
        font: inherit;
        font-size: 13px;
        line-height: 1.3;
        text-align: start;
        overflow: hidden;
        cursor: pointer;
        display: flex;
        flex-direction: column;
        align-items: stretch;
        justify-content: flex-start;
      }
      .ev:focus-visible {
        outline: 2px solid var(--ortus-text);
        outline-offset: 1px;
        z-index: 2;
      }
      .ev strong {
        display: -webkit-box;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
        font-weight: 600;
        overflow: hidden;
        overflow-wrap: anywhere;
      }
      .ev span {
        color: var(--ortus-text-2);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .ev.waiting {
        border-style: dashed;
        border-inline-start-style: solid;
      }
      .ev.short {
        padding-block: 2px;
      }
      .ev.short strong {
        -webkit-line-clamp: 1;
      }
      .ev.declined {
        opacity: 0.5;
      }
      .ev.declined strong {
        text-decoration: line-through;
      }
      .ev.allday {
        position: static;
        padding-block: 2px;
      }
      .now {
        position: absolute;
        inset-inline: -2px;
        block-size: 2px;
        background: var(--ortus-red);
        pointer-events: none;
        z-index: 1;
      }
      .now::before {
        content: "";
        position: absolute;
        inset-inline-start: -3px;
        inset-block-start: -4px;
        inline-size: 10px;
        block-size: 10px;
        border-radius: 50%;
        background: var(--ortus-red);
      }
      .month {
        display: grid;
        grid-template-columns: repeat(7, 1fr);
        grid-auto-rows: 1fr;
        min-block-size: 0;
      }
      .month > div {
        border-inline-start: 1px solid var(--ortus-line);
        border-block-start: 1px solid var(--ortus-line);
        padding: 6px;
        min-block-size: 0;
        overflow: hidden;
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .month .n {
        font-size: 13px;
        color: var(--ortus-text-2);
      }
      .month .n.today {
        color: var(--ortus-accent);
        font-weight: 700;
      }
      .month .other .n {
        color: var(--ortus-text-3);
      }
      .month .ev {
        position: static;
        padding-block: 1px;
        white-space: nowrap;
      }
      .month .ev strong {
        -webkit-line-clamp: 1;
      }
      /* The day: a timeline of rows, a time and a card each. */
      .agenda {
        min-block-size: 0;
        overflow-y: auto;
        padding-inline-end: 4px;
      }
      .timeline {
        margin: 0;
        padding: 0;
        list-style: none;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .timeline > li {
        display: flex;
        gap: 16px;
        align-items: stretch;
      }
      .timeline .time {
        flex: 0 0 64px;
        padding-block-start: 14px;
        font-size: 13px;
        color: var(--ortus-text-3);
        font-variant-numeric: tabular-nums;
      }
      .item {
        --c: transparent;
        position: relative;
        flex: 1;
        min-inline-size: 0;
        display: flex;
        align-items: center;
        gap: 12px;
        padding-block: 14px;
        padding-inline: 18px;
        border-radius: 14px;
        border: 1px solid color-mix(in srgb, var(--k) 30%, transparent);
        border-inline-start: 3px solid var(--c);
        background: color-mix(in srgb, var(--k) 10%, var(--ortus-bg));
        transition: background calc(120ms * var(--ortus-motion, 1));
      }
      .item:hover {
        background: color-mix(in srgb, var(--k) 15%, var(--ortus-bg));
      }
      .item.call {
        background: color-mix(in srgb, var(--k) 14%, var(--ortus-bg));
        border-color: color-mix(in srgb, var(--k) 45%, transparent);
        border-inline-start-color: var(--c);
      }
      .item:has(.open:focus-visible) {
        outline: 2px solid var(--ortus-text);
        outline-offset: 2px;
      }
      .item .dot {
        flex: none;
        inline-size: 10px;
        block-size: 10px;
        border-radius: 50%;
        background: var(--k);
      }
      .item .what {
        flex: 1;
        min-inline-size: 0;
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .item .open {
        margin: 0;
        padding: 0;
        border: 0;
        background: none;
        color: var(--ortus-text);
        font: inherit;
        font-size: 15px;
        font-weight: 500;
        text-align: start;
        text-decoration: none;
        cursor: pointer;
        overflow-wrap: anywhere;
      }
      .item .open:focus-visible {
        outline: none;
      }
      /* The whole card opens the event; Join stays its own link above it. */
      .item .open::after {
        content: "";
        position: absolute;
        inset: 0;
        border-radius: 14px;
      }
      .item .meta {
        font-size: 13px;
        color: var(--ortus-text-3);
        overflow-wrap: anywhere;
      }
      .item .state {
        flex: none;
        font-size: 13px;
        color: var(--k);
      }
      .item .join {
        position: relative;
        z-index: 1;
        flex: none;
        display: inline-flex;
        align-items: center;
        min-block-size: 40px;
        padding-inline: 14px;
        border-radius: 10px;
        background: var(--ortus-accent);
        color: var(--ortus-bg);
        font-size: 14px;
        font-weight: 600;
        text-decoration: none;
      }
      .item .join:focus-visible {
        outline: 2px solid var(--ortus-text);
        outline-offset: 2px;
      }
      .item.done .open,
      .item.declined .open {
        color: var(--ortus-text-2);
      }
      .item.declined .open {
        text-decoration: line-through;
      }
      .item[data-kind="free"] {
        --k: var(--ortus-text-3);
        border: 1px dashed var(--ortus-line-input);
        background: transparent;
      }
      .item[data-kind="free"]:hover {
        background: var(--ortus-surface);
      }
      .item[data-kind="free"] .dot {
        background: transparent;
        border: 2px solid var(--ortus-text-3);
        box-sizing: border-box;
      }
      .item[data-kind="free"] .open {
        color: var(--ortus-text-2);
      }
      .timeline > li.now-row {
        align-items: center;
      }
      .now-row .time {
        padding: 0;
        font-weight: 600;
        color: var(--ortus-red);
      }
      .now-row .line {
        position: relative;
        flex: 1;
        block-size: 2px;
        border-radius: 1px;
        background: var(--ortus-red);
      }
      .now-row .line::before {
        content: "";
        position: absolute;
        inset-inline-start: -5px;
        inset-block-start: -4px;
        inline-size: 10px;
        block-size: 10px;
        border-radius: 50%;
        background: var(--ortus-red);
      }
      .quiet {
        margin: 0;
        font-size: 14px;
        color: var(--ortus-text-3);
      }
      /* The day's aside: this week, what the colours mean, the calendars. */
      aside.week > section {
        box-sizing: border-box;
        padding: 18px;
        border-radius: 16px;
        border: 1px solid var(--ortus-line);
        background: var(--ortus-surface);
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .strip {
        display: grid;
        grid-template-columns: repeat(7, minmax(0, 1fr));
        gap: 6px;
        text-align: center;
      }
      .strip button {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 2px;
        min-block-size: 44px;
        padding-block: 4px;
        padding-inline: 0;
        border: 0;
        border-radius: 8px;
        background: transparent;
        color: var(--ortus-text);
        font: inherit;
        font-size: 14px;
        cursor: pointer;
      }
      .strip button small {
        font-size: 12px;
        color: var(--ortus-text-3);
      }
      .strip button.weekend {
        color: var(--ortus-text-3);
      }
      .strip button[aria-pressed="true"] {
        background: var(--ortus-current);
        outline: 1px solid var(--ortus-line-strong);
      }
      .strip button.today {
        background: var(--ortus-accent);
        color: var(--ortus-bg);
        font-weight: 600;
      }
      .strip button.today small {
        color: var(--ortus-bg);
      }
      .strip button:focus-visible,
      .mini td button:focus-visible {
        outline: 2px solid var(--ortus-accent);
        outline-offset: 1px;
      }
      .legend {
        margin: 0;
        padding: 0;
        list-style: none;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .legend li {
        display: flex;
        gap: 10px;
        align-items: center;
        font-size: 14px;
      }
      .legend li::before {
        content: "";
        inline-size: 10px;
        block-size: 10px;
        border-radius: 50%;
        background: var(--k);
      }
      /* The event editor. */
      dialog {
        inline-size: min(640px, calc(100vw - 32px));
        max-inline-size: calc(100vw - 16px);
        max-block-size: 92dvh;
        box-sizing: border-box;
        padding: 0;
        overflow-y: auto;
        border-radius: 20px;
        border: 1px solid var(--ortus-glass-line, var(--ortus-line-strong));
        background: var(--ortus-glass-strong, var(--ortus-surface));
        box-shadow:
          var(--ortus-glass-shadow, none),
          0 30px 80px rgba(0, 0, 0, 0.55);
        backdrop-filter: blur(24px);
        color: var(--ortus-text);
      }
      dialog::backdrop {
        background: rgb(5 6 10 / 0.6);
      }
      form {
        display: grid;
        gap: 16px;
        padding: 22px;
      }
      form h2 {
        margin: 0;
        font-size: 18px;
        font-weight: 600;
      }
      .head {
        display: flex;
        align-items: center;
        gap: 12px;
      }
      .head h2 {
        flex: 1;
      }
      .x {
        inline-size: 40px;
        block-size: 40px;
        padding: 0;
        border: 0;
        color: var(--ortus-text-2);
        font-size: 22px;
        font-weight: 400;
      }
      form input:not([type="checkbox"]):not([type="radio"]),
      .input {
        box-sizing: border-box;
        inline-size: 100%;
        min-block-size: 44px;
        padding-inline: 12px;
        border-radius: 10px;
        border: 1px solid var(--ortus-line-input);
        background-color: var(--ortus-field, var(--ortus-surface-2));
        color: var(--ortus-text);
        font: inherit;
        font-size: 14px;
        color-scheme: dark;
      }
      textarea.input {
        padding-block: 10px;
        line-height: 1.5;
        resize: vertical;
      }
      select.input {
        padding-inline-end: 34px;
      }
      form input.title {
        block-size: 48px;
        font-size: 18px;
        font-weight: 600;
      }
      .row {
        display: flex;
        gap: 10px;
        flex-wrap: wrap;
        align-items: end;
      }
      .row > label {
        flex: 1;
      }
      .when {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 10px;
      }
      .when.all-day {
        grid-template-columns: minmax(0, 1fr);
      }
      label.field {
        display: grid;
        gap: 6px;
        margin: 0;
        font-size: 13px;
        font-weight: 400;
        color: var(--ortus-text-2);
      }
      label.check {
        display: flex;
        align-items: center;
        gap: 10px;
        min-block-size: 44px;
        margin: 0;
        font-size: 14px;
        font-weight: 400;
        color: var(--ortus-text);
        cursor: pointer;
      }
      label.check input {
        flex: none;
        margin: 0;
      }
      .kinds {
        border: 0;
        margin: 0;
        padding: 0;
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
      }
      .kinds legend {
        padding: 0;
        margin-block-end: 8px;
        font-size: 13px;
        color: var(--ortus-text-2);
      }
      .kinds label {
        display: flex;
        align-items: center;
        gap: 8px;
        block-size: 40px;
        margin: 0;
        padding-inline: 14px;
        border-radius: 20px;
        border: 1px solid var(--ortus-line-input);
        color: var(--ortus-text);
        font-size: 14px;
        font-weight: 400;
        cursor: pointer;
        transition: background calc(120ms * var(--ortus-motion, 1));
      }
      .kinds input {
        margin: 0;
        inline-size: 16px;
        block-size: 16px;
        accent-color: var(--k);
      }
      .kinds label:has(input:checked) {
        border-color: var(--k);
        background: color-mix(in srgb, var(--k) 18%, transparent);
      }
      .kinds label:has(input:focus-visible) {
        outline: 2px solid var(--ortus-text);
        outline-offset: 2px;
      }
      .chips {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        min-block-size: 44px;
        padding-block: 4px;
        padding-inline: 8px;
        box-sizing: border-box;
        border-radius: 10px;
        border: 1px solid var(--ortus-line-input);
        background: var(--ortus-field, var(--ortus-surface-2));
      }
      .chips:focus-within {
        outline: 2px solid var(--ortus-accent);
        outline-offset: 2px;
      }
      .chip {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        max-inline-size: 100%;
        min-block-size: 32px;
        padding-inline: 10px 2px;
        border-radius: 16px;
        background: var(--ortus-hover);
        font-size: 13px;
      }
      .chip > span:first-child {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .chip .outside {
        font-size: 11px;
        font-weight: 600;
        color: var(--ortus-orange);
      }
      .chip button {
        inline-size: 28px;
        block-size: 28px;
        padding: 0;
        border: 0;
        border-radius: 50%;
        background: transparent;
        color: var(--ortus-text-2);
        font: inherit;
        font-size: 16px;
        cursor: pointer;
      }
      .chip button:hover {
        background: var(--ortus-line-strong);
        color: var(--ortus-text);
      }
      .chip button:focus-visible {
        outline: 2px solid var(--ortus-accent);
      }
      .entry {
        position: relative;
        display: flex;
        flex: 1;
        min-inline-size: 120px;
      }
      form .entry input.plain {
        min-block-size: 32px;
        block-size: 32px;
        padding: 0;
        border: 0;
        border-radius: 0;
        background: none;
        outline: none;
      }
      [role="listbox"] {
        position: absolute;
        inset-block-start: calc(100% + 6px);
        inset-inline-start: -8px;
        z-index: 4;
        box-sizing: border-box;
        inline-size: 320px;
        max-inline-size: calc(100vw - 64px);
        margin: 0;
        padding: 6px;
        list-style: none;
        border-radius: 12px;
        border: 1px solid var(--ortus-line-strong);
        background: var(--ortus-surface-raised, var(--ortus-surface));
        box-shadow: 0 16px 40px rgba(0, 0, 0, 0.5);
      }
      [role="option"] {
        display: grid;
        gap: 2px;
        padding: 8px;
        border-radius: 8px;
        font-size: 14px;
        cursor: pointer;
      }
      [role="option"] small {
        font-size: 12px;
        color: var(--ortus-text-3);
      }
      [role="option"][aria-selected="true"],
      [role="option"]:hover {
        background: var(--ortus-hover);
      }
      .find h3 {
        margin-block: 0 8px;
        margin-inline: 0;
        font-size: 13px;
        font-weight: 500;
        color: var(--ortus-text-2);
      }
      .times {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
      }
      .times button {
        block-size: 40px;
        padding-inline: 14px;
        border-radius: 10px;
        border: 1px solid var(--ortus-line-input);
        background: transparent;
        color: var(--ortus-text);
        font: inherit;
        font-size: 14px;
        font-weight: 500;
        cursor: pointer;
      }
      .times button[aria-pressed="true"] {
        border-color: var(--ortus-accent);
        background: color-mix(in srgb, var(--ortus-accent) 18%, transparent);
      }
      .times button:focus-visible {
        outline: 2px solid var(--ortus-accent);
        outline-offset: 2px;
      }
      .extras {
        display: flex;
        flex-wrap: wrap;
        gap: 16px;
        align-items: center;
      }
      .remind {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .remind label {
        margin: 0;
        font-size: 14px;
        font-weight: 400;
        color: var(--ortus-text);
      }
      .remind select {
        inline-size: auto;
      }
      details.more {
        border-block-start: 1px solid var(--ortus-line);
        padding-block-start: 4px;
      }
      details.more summary {
        display: flex;
        align-items: center;
        min-block-size: 44px;
        font-size: 14px;
        color: var(--ortus-text-2);
        cursor: pointer;
      }
      details.more summary:focus-visible {
        outline: 2px solid var(--ortus-accent);
        outline-offset: 2px;
      }
      details.more > div {
        display: grid;
        gap: 10px;
        padding-block-end: 4px;
      }
      .hint {
        margin: 0;
        font-size: 13px;
        color: var(--ortus-text-3);
      }
      .people {
        margin: 0;
        padding: 0;
        list-style: none;
        display: grid;
        gap: 4px;
        font-size: 14px;
      }
      .people li {
        display: flex;
        justify-content: space-between;
        gap: 12px;
      }
      .people span {
        color: var(--ortus-text-3);
      }
      .actions {
        display: flex;
        gap: 10px;
        justify-content: flex-end;
        flex-wrap: wrap;
      }
      .actions .button {
        min-block-size: 44px;
        font-size: 14px;
      }
      .actions .start {
        margin-inline-end: auto;
      }
      .error {
        margin: 0;
        color: var(--ortus-red);
        font-size: 14px;
      }
      .detail {
        display: grid;
        gap: 8px;
        font-size: 14px;
        color: var(--ortus-text-2);
      }
      .detail p {
        margin: 0;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      }
      .phone {
        display: none;
      }
      /* A phone: one pane at a time. The week is one day (the timeline),
         or the month; the small month and the calendars are behind a
         button. */
      @media (max-width: 720px) {
        header.top {
          gap: 8px;
          padding-block: 10px;
          padding-inline: 12px;
        }
        .phone {
          display: inline-flex;
        }
        .quick {
          inline-size: 44px;
          padding: 0;
          font-size: 22px;
        }
        .steps,
        .segment[role="group"] {
          order: 1;
        }
        .range,
        .range.day {
          order: 2;
          flex-basis: 100%;
          font-size: 20px;
        }
        .summary {
          order: 3;
          flex-basis: 100%;
        }
        .segment button {
          padding-inline: 10px;
        }
        .segment button,
        .nav {
          block-size: 44px;
        }
        .nav {
          inline-size: 44px;
        }
        .button {
          min-block-size: 44px;
        }
        .body,
        .body.day {
          grid-template-columns: minmax(0, 1fr);
          padding-block: 4px 12px;
          padding-inline: 12px;
        }
        /* The day scrolls as one: the timeline, then this week. */
        .body.day {
          overflow-y: auto;
          align-content: start;
        }
        .body.day .agenda {
          overflow: visible;
        }
        aside.panel {
          display: none;
        }
        .body.side aside.panel {
          display: flex;
        }
        .body.side .grid,
        .body.side .agenda,
        .body.side aside.week {
          display: none;
        }
        aside.week {
          overflow: visible;
        }
        .back {
          align-self: start;
          gap: 6px;
        }
        .mini td button {
          inline-size: 44px;
          block-size: 44px;
          max-inline-size: 100%;
          margin-block: 0;
        }
        .cals label {
          min-block-size: 44px;
        }
        .heads,
        .cols {
          grid-template-columns: 48px repeat(var(--days), minmax(0, 1fr));
        }
        .heads > div {
          padding-inline: 4px;
          min-inline-size: 0;
          overflow: hidden;
        }
        .hours div {
          padding-inline-start: 6px;
        }
        .timeline > li {
          gap: 8px;
        }
        .timeline .time {
          flex-basis: 44px;
          font-size: 12px;
        }
        .item {
          flex-wrap: wrap;
          padding-inline: 12px;
        }
        .item .join {
          min-block-size: 44px;
        }
        .month > div {
          padding: 3px;
          min-inline-size: 0;
        }
        .month .ev {
          inset-inline: 0;
          margin: 0;
          padding-inline: 4px;
          font-size: 11px;
        }
        form {
          padding: 16px;
        }
        .x,
        .times button,
        .kinds label {
          min-block-size: 44px;
          block-size: auto;
        }
        .x {
          inline-size: 44px;
        }
        .when {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
        .when > label:first-child {
          grid-column: 1 / -1;
        }
        .chip {
          min-block-size: 44px;
        }
        .chip button {
          inline-size: 44px;
          block-size: 44px;
        }
        form .entry input.plain {
          min-block-size: 44px;
        }
      }
    `,
  ];

  private readonly localize = new LocalizeController(this);

  @state() private view: View = "week";
  @state() private anchor = Date.now();
  @state() private calendars: CalendarInfo[] = [];
  @state() private off = new Set<string>();
  @state() private events: CalEvent[] = [];
  @state() private tasks: TaskDue[] = [];
  @state() private reviews: ReviewWaiting[] = [];
  @state() private draft: Draft | null = null;
  @state() private opened: CalEvent | null = null;
  @state() private times: number[] = [];
  /** Whether times that work have been asked for these people at least once. */
  @state() private found = false;
  /** Whether each address invited has a calendar here (from /calendar/free). */
  @state() private here: Record<string, boolean> = {};
  /** The address being typed in the people field. */
  @state() private typing = "";
  @state() private suggestions: Person[] = [];
  @state() private active = 0;
  @state() private error = "";
  @state() private busy = false;
  @state() private now = Date.now();
  /** A phone-sized screen: one day instead of the week, the side panel behind a button. */
  @state() private narrow = false;
  /** On a phone: the side panel (month and calendars) shows instead of the grid. */
  @state() private side = false;
  private readonly phone = window.matchMedia("(max-width: 720px)");
  private account: Me | null = null;
  /** The apps switched on (from /apps), or null when not known. */
  private apps: Set<string> | null = null;
  private appsAsked = false;
  /** A new event asked for in the address (?new=1, ?with= a person to
   * invite, as People's Schedule does), opened once the calendars are in. */
  private asked: { with: string } | null = null;
  private timer = 0;
  private freeTimer = 0;
  private freeAsked = 0;
  private suggestTimer = 0;

  @query("dialog.editor") private editor!: HTMLDialogElement;
  @query("dialog.viewer") private viewer!: HTMLDialogElement;
  @query(".scroll") private scroller?: HTMLElement;

  override connectedCallback(): void {
    super.connectedCallback();
    const p = new URLSearchParams(location.search);
    const v = p.get("view");
    if (v === "day" || v === "week" || v === "month") this.view = v;
    const at = Number(p.get("date"));
    if (at) this.anchor = at;
    if (p.get("new") === "1") this.asked = { with: p.get("with") ?? "" };
    try {
      const hidden = JSON.parse(
        localStorage.getItem("ortus.calendar.hidden") ?? "[]",
      ) as string[];
      this.off = new Set(hidden);
    } catch {
      /* no storage */
    }
    this.narrow = this.phone.matches;
    this.phone.addEventListener("change", this.onPhone);
    void this.load();
    this.timer = window.setInterval(() => (this.now = Date.now()), 60_000);
    window.addEventListener("keydown", this.onKey);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.clearInterval(this.timer);
    window.removeEventListener("keydown", this.onKey);
    this.phone.removeEventListener("change", this.onPhone);
  }

  private readonly onPhone = () => {
    this.narrow = this.phone.matches;
    if (!this.narrow) this.side = false;
    void this.load();
  };

  /** What the screen shows: on a phone the week is one day at a time. */
  private get shownView(): View {
    return this.narrow && this.view === "week" ? "day" : this.view;
  }

  private readonly onKey = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      this.newEvent(nextHalfHour(Date.now()));
    }
  };

  protected override firstUpdated(): void {
    this.scrollToMorning();
  }

  protected override updated(changed: PropertyValues): void {
    if (changed.has("view") || changed.has("narrow") || changed.has("side"))
      this.scrollToMorning();
  }

  private scrollToMorning(): void {
    requestAnimationFrame(() => {
      if (this.scroller) this.scroller.scrollTop = FIRST_HOUR * HOUR_PX;
    });
  }

  /** The days the screen shows. */
  private range(): [number, number] {
    if (this.shownView === "day")
      return [startOfDay(this.anchor), addDays(startOfDay(this.anchor), 1)];
    if (this.shownView === "week")
      return [monday(this.anchor), addDays(monday(this.anchor), 7)];
    const first = monday(startOfMonth(this.anchor));
    return [first, addDays(first, 42)];
  }

  /** The events loaded: the day comes with its week, for "This week". */
  private loadRange(): [number, number] {
    if (this.shownView === "month") return this.range();
    return [monday(this.anchor), addDays(monday(this.anchor), 7)];
  }

  private async load(): Promise<void> {
    try {
      this.account ??= await me();
      if (!this.appsAsked) {
        this.appsAsked = true;
        await call<{ apps: { id: string }[] }>("GET", "/apps")
          .then((r) => (this.apps = new Set(r.apps.map((a) => a.id))))
          .catch(() => (this.apps = null));
      }
      if (!this.calendars.length)
        this.calendars = (
          await call<{ calendars: CalendarInfo[] }>(
            "GET",
            "/calendar/calendars",
          )
        ).calendars;
      const [from, to] = this.loadRange();
      this.events = (
        await call<{ events: CalEvent[] }>(
          "GET",
          `/calendar/events?from=${from}&to=${to}`,
        )
      ).events;
      if (this.asked) this.openAsked(this.asked.with);
    } catch (e) {
      this.error = e instanceof ApiError ? e.message : String(e);
    }
    if (this.shownView === "day") void this.loadDue();
  }

  /** Tasks due and reviews waiting, when their apps are on; nothing otherwise. */
  private async loadDue(): Promise<void> {
    const [tasks, reviews] = await Promise.all([
      this.apps?.has("tasks")
        ? call<{ tasks: TaskDue[] }>("GET", "/tasks/mine")
            .then((r) => r.tasks)
            .catch(() => [])
        : Promise.resolve([]),
      this.apps?.has("docs")
        ? call<{ waiting: ReviewWaiting[] }>("GET", "/docs/reviews/mine")
            .then((r) => r.waiting)
            .catch(() => [])
        : Promise.resolve([]),
    ]);
    this.tasks = tasks;
    this.reviews = reviews;
  }

  private go(view: View, anchor: number): void {
    this.view = view;
    this.anchor = anchor;
    const url = new URL(location.href);
    url.searchParams.set("view", view);
    url.searchParams.set("date", String(startOfDay(anchor)));
    history.replaceState(history.state, "", url);
    void this.load();
  }

  private step(n: number): void {
    if (this.view === "month") this.go("month", addMonths(this.anchor, n));
    else
      this.go(
        this.view,
        addDays(this.anchor, n * (this.shownView === "week" ? 7 : 1)),
      );
  }

  private toggle(id: string): void {
    const hidden = new Set(this.off);
    if (hidden.has(id)) hidden.delete(id);
    else hidden.add(id);
    this.off = hidden;
    try {
      localStorage.setItem(
        "ortus.calendar.hidden",
        JSON.stringify([...hidden]),
      );
    } catch {
      /* no storage */
    }
  }

  private color(calendar: string): string {
    const name =
      this.calendars.find((c) => c.id === calendar)?.color ?? "accent";
    return name === "violet" ? "#b48cff" : `var(--ortus-${name})`;
  }

  private shown(): CalEvent[] {
    return this.events.filter((e) => !this.off.has(e.calendar));
  }

  // --- what the day and the week hold ---

  /** The day's timeline: events, tasks due, reviews waiting, free gaps, in order. */
  private rows(day: number): Row[] {
    const next = addDays(day, 1);
    const now = this.now;
    const rows: Row[] = [];
    const busy: [number, number][] = [];
    for (const e of this.shown()) {
      const kind = kindOf(e);
      const declined = e.answer === "DECLINED";
      if (e.allDay) {
        // All-day events are dates (midnight UTC); the middle of the day is safely inside.
        if (!(e.start < next + DAY / 2 && e.end > day + DAY / 2)) continue;
      } else if (!(e.start < next && e.end > day)) continue;
      if (!e.allDay && !declined) busy.push([e.start, e.end]);
      const join = joinOf(e);
      const place = e.location.trim();
      const meta = [
        t(this.localize, KIND_KEYS[e.call ? "call" : kind]),
        e.allDay ? null : span(e.end - e.start),
        e.attendees.length
          ? t(this.localize, "peopleCount", { count: e.attendees.length })
          : null,
        place && place !== join ? place : null,
      ]
        .filter(Boolean)
        .join(" · ");
      rows.push({
        key: `e-${e.id}-${e.start}`,
        kind,
        start: e.allDay ? day : Math.max(e.start, day),
        end: e.end,
        allDay: e.allDay,
        title: e.summary,
        meta,
        event: e,
        join,
        done: !e.allDay && e.end <= now,
        declined,
      });
    }
    for (const task of this.tasks) {
      if (task.dueAt === null || task.dueAt < day || task.dueAt >= next) continue;
      if (task.state === "done") continue;
      rows.push({
        key: `t-${task.id}`,
        kind: "deadline",
        start: task.dueAt,
        end: task.dueAt,
        title: task.title,
        meta: [t(this.localize, "kindDeadline"), task.projectName]
          .filter(Boolean)
          .join(" · "),
        href: `/tasks?project=${encodeURIComponent(task.project)}&task=${encodeURIComponent(task.id)}`,
      });
    }
    for (const r of this.reviews) {
      const step =
        r.steps.find((s) => s.state === "current" && s.user === this.account?.id) ??
        r.steps.find((s) => s.state === "current");
      const due = step?.dueAt ?? null;
      if (due === null || due < day || due >= next) continue;
      rows.push({
        key: `r-${r.id}`,
        kind: "approval",
        start: due,
        end: due,
        title: r.name,
        meta: [t(this.localize, "kindApproval"), r.by].filter(Boolean).join(" · "),
        href: `/docs?review=${encodeURIComponent(r.id)}`,
      });
    }
    // Free gaps in the working day, from now on (none in the past).
    const today = startOfDay(now);
    if (day >= today) {
      let [from, to] = workday(day);
      if (day === today) from = Math.max(from, Math.ceil(now / (15 * 60_000)) * 15 * 60_000);
      for (const [a, b] of gaps(busy, from, to)) {
        if (b - a < MIN_GAP) continue;
        rows.push({
          key: `f-${a}`,
          kind: "free",
          start: a,
          end: b,
          title: t(this.localize, "freeFor", { time: span(b - a, "long") }),
          meta: t(this.localize, "freeAdd"),
        });
      }
    }
    return rows.sort(
      (a, b) =>
        Number(!!b.allDay) - Number(!!a.allDay) ||
        a.start - b.start ||
        Number(a.kind === "free") - Number(b.kind === "free"),
    );
  }

  /** "3 meetings · 2 hr 15 min of focus left". */
  private summary(day: number): string {
    const next = addDays(day, 1);
    const today = startOfDay(this.now);
    const timed = this.shown().filter(
      (e) => !e.allDay && e.answer !== "DECLINED" && e.start < next && e.end > day,
    );
    const meetings = timed.filter((e) => kindOf(e) === "meeting").length;
    let focus = 0;
    for (const e of timed.filter((e) => kindOf(e) === "focus")) {
      const from = Math.max(e.start, day, day === today ? this.now : 0);
      focus += Math.max(0, Math.min(e.end, next) - from);
    }
    const parts = [
      meetings
        ? t(this.localize, "summaryMeetings", { count: meetings })
        : t(this.localize, "noMeetings"),
    ];
    if (focus > 0 && day >= today)
      parts.push(
        t(this.localize, day === today ? "focusLeft" : "focusPlanned", {
          time: span(focus),
        }),
      );
    return parts.join(" · ");
  }

  /** The load of the week from `start` (a Monday): meetings, focus, free working time. */
  private load7(start: number): { meetings: number; focus: number; free: number } {
    const end = addDays(start, 7);
    let meetings = 0;
    let focus = 0;
    const busy: [number, number][] = [];
    for (const e of this.shown()) {
      if (e.allDay || e.answer === "DECLINED" || e.end <= start || e.start >= end) continue;
      const length = Math.min(e.end, end) - Math.max(e.start, start);
      const kind = kindOf(e);
      if (kind === "focus") focus += length;
      else if (kind !== "deadline") meetings += length;
      busy.push([e.start, e.end]);
    }
    let free = 0;
    for (let i = 0; i < 5; i++) {
      const [from, to] = workday(addDays(start, i));
      for (const [a, b] of gaps(busy, from, to)) free += b - a;
    }
    return { meetings, focus, free };
  }

  // --- the editor ---

  /** The new event the address asked for, with the person to invite;
   * the address forgets it, so a reload does not open it again. */
  private openAsked(person: string): void {
    this.asked = null;
    const url = new URL(location.href);
    url.searchParams.delete("new");
    url.searchParams.delete("with");
    history.replaceState(history.state, "", url);
    this.newEvent(nextHalfHour(Date.now()));
    if (person) this.addPerson({ email: person, name: null });
  }

  private newEvent(start: number, end = start + 30 * 60_000): void {
    this.draft = {
      id: null,
      calendar:
        this.calendars.find((c) => !this.off.has(c.id))?.id ??
        this.calendars[0]?.id ??
        "",
      summary: "",
      date: dateValue(start),
      startTime: timeValue(start),
      endTime: timeValue(end),
      allDay: false,
      location: "",
      description: "",
      people: [],
      repeat: "none",
      kind: "meeting",
      private: false,
      call: false,
      remind: null,
    };
    this.times = [];
    this.found = false;
    this.typing = "";
    this.suggestions = [];
    this.error = "";
    void this.updateComplete.then(() => {
      this.viewer?.close();
      this.editor.showModal();
      this.editor
        .querySelector<HTMLInputElement>("input[name=summary]")
        ?.focus();
    });
  }

  private edit(e: CalEvent): void {
    const mine = this.account?.email.toLowerCase() ?? "";
    this.draft = {
      id: e.id,
      calendar: e.calendar,
      summary: e.summary,
      date: dateValue(e.start),
      startTime: timeValue(e.start),
      endTime: timeValue(e.end),
      allDay: e.allDay,
      location: e.location,
      description: e.description,
      people: e.attendees
        .filter((a) => a.email.toLowerCase() !== mine)
        .map((a) => ({ email: a.email.toLowerCase(), name: a.name })),
      repeat: e.repeat === "other" ? "none" : e.repeat,
      kind: kindOf(e),
      private: e.private,
      call: !!e.call,
      remind: e.remind ?? null,
    };
    this.times = [];
    this.found = false;
    this.typing = "";
    this.suggestions = [];
    this.error = "";
    this.viewer.close();
    void this.updateComplete.then(() => {
      this.editor.showModal();
      this.findTimes();
    });
  }

  private open(e: CalEvent): void {
    this.opened = e;
    this.error = "";
    void this.updateComplete.then(() => this.viewer.showModal());
  }

  /** The addresses invited: the chips, and an address still being typed. */
  private people(): string[] {
    const out = (this.draft?.people ?? []).map((p) => p.email);
    const typed = this.typing.trim().toLowerCase();
    if (ADDRESS.test(typed) && !out.includes(typed)) out.push(typed);
    return out;
  }

  private set<K extends keyof Draft>(field: K, value: Draft[K]): void {
    if (!this.draft) return;
    this.draft = { ...this.draft, [field]: value };
    if (
      field === "people" ||
      field === "date" ||
      field === "startTime" ||
      field === "endTime" ||
      field === "allDay"
    )
      this.findTimesSoon();
  }

  private findTimesSoon(): void {
    window.clearTimeout(this.freeTimer);
    this.freeTimer = window.setTimeout(() => this.findTimes(), 300);
  }

  /** Times that work for everyone here, on the chosen day and the weekdays after it. */
  private findTimes(): void {
    const d = this.draft;
    const people = this.people();
    const asked = ++this.freeAsked;
    if (!d || !people.length || !TIME.test(d.startTime) || !TIME.test(d.endTime)) {
      this.times = [];
      this.found = false;
      return;
    }
    const minutes = Math.max(
      15,
      Math.round(
        (fromInputs(d.date, d.endTime) - fromInputs(d.date, d.startTime)) /
          60_000,
      ),
    );
    const soonest = nextHalfHour(Date.now());
    const first = fromInputs(d.date, "00:00");
    const spans: [number, number][] = [];
    for (let i = 0; spans.length < FREE_DAYS && i < 14; i++) {
      const day = addDays(first, i);
      const weekday = new Date(day).getDay();
      if (i > 0 && (weekday === 0 || weekday === 6)) continue;
      const [open, close] = workday(day);
      const from = Math.max(open, soonest);
      if (d.allDay) break;
      if (close - from >= minutes * 60_000) spans.push([from, close]);
    }
    const ask = (from: number, to: number, limit: number) =>
      call<{ times: number[]; people: { email: string; here: boolean }[] }>(
        "GET",
        `/calendar/free?people=${encodeURIComponent(people.join(","))}&from=${from}&to=${to}&minutes=${minutes}&limit=${limit}`,
      ).catch(() => ({ times: [] as number[], people: [] }));
    // Without a day to look at, still learn who has a calendar here.
    const asks = spans.length
      ? spans.map(([from, to]) => ask(from, to, FREE_PER_DAY))
      : [ask(soonest, soonest + H, 0)];
    void Promise.all(asks).then((answers) => {
      if (asked !== this.freeAsked) return;
      const here = { ...this.here };
      for (const a of answers) for (const p of a.people) here[p.email] = p.here;
      this.here = here;
      this.times = d.allDay ? [] : answers.flatMap((a) => a.times);
      this.found = true;
    });
  }

  private pick(time: number): void {
    const d = this.draft;
    if (!d) return;
    const length =
      fromInputs(d.date, d.endTime) - fromInputs(d.date, d.startTime);
    this.draft = {
      ...d,
      date: dateValue(time),
      startTime: timeValue(time),
      endTime: timeValue(time + length),
    };
  }

  // --- people as chips ---

  private addPerson(p: Person): void {
    const d = this.draft;
    if (!d) return;
    const email = p.email.trim().toLowerCase();
    this.typing = "";
    this.suggestions = [];
    if (!ADDRESS.test(email) || d.people.some((x) => x.email === email)) return;
    this.set("people", [...d.people, { email, name: p.name }]);
  }

  private dropPerson(p: Person): void {
    const d = this.draft;
    if (!d) return;
    this.set(
      "people",
      d.people.filter((x) => x.email !== p.email),
    );
    this.renderRoot.querySelector<HTMLInputElement>("#people")?.focus();
  }

  private onTyping(e: InputEvent): void {
    const value = (e.target as HTMLInputElement).value;
    // Addresses pasted or typed with a separator become chips at once.
    if (/[,;\s]/.test(value)) {
      const parts = value.split(/[,;\s]+/);
      const rest = parts.pop() ?? "";
      for (const part of parts) if (ADDRESS.test(part)) this.addPerson({ email: part, name: null });
      this.typing = rest;
      (e.target as HTMLInputElement).value = rest;
    } else this.typing = value;
    this.findTimesSoon();
    window.clearTimeout(this.suggestTimer);
    this.suggestTimer = window.setTimeout(() => void this.suggest(), 150);
  }

  /** Colleagues and one's contacts matching what is typed. */
  private async suggest(): Promise<void> {
    const q = this.typing.trim();
    if (!q) {
      this.suggestions = [];
      return;
    }
    const query = encodeURIComponent(q);
    const [colleagues, contacts] = await Promise.all([
      call<{ people: { name: string; email: string }[] }>("GET", `/people/directory?q=${query}`)
        .then((r) => r.people)
        .catch(() => []),
      call<{ contacts: { name: string; emails: string[] }[] }>("GET", `/people/contacts?q=${query}`)
        .then((r) => r.contacts)
        .catch(() => []),
    ]);
    if (q !== this.typing.trim()) return;
    const mine = this.account?.email.toLowerCase() ?? "";
    const taken = new Set([mine, ...(this.draft?.people ?? []).map((p) => p.email)]);
    const out: Person[] = [];
    const here = { ...this.here };
    for (const c of colleagues) {
      const email = c.email.toLowerCase();
      here[email] = true;
      if (!taken.has(email)) out.push({ email, name: c.name || null }), taken.add(email);
    }
    for (const c of contacts)
      for (const raw of c.emails) {
        const email = raw.toLowerCase();
        if (!taken.has(email)) out.push({ email, name: c.name || null }), taken.add(email);
      }
    this.here = here;
    this.suggestions = out.slice(0, 6);
    this.active = 0;
  }

  private onPeopleKey(e: KeyboardEvent): void {
    const shown = this.suggestions;
    if (e.key === "ArrowDown" && shown.length) {
      e.preventDefault();
      this.active = (this.active + 1) % shown.length;
    } else if (e.key === "ArrowUp" && shown.length) {
      e.preventDefault();
      this.active = (this.active - 1 + shown.length) % shown.length;
    } else if (e.key === "Escape" && shown.length) {
      // Close the suggestions, not the dialog.
      e.preventDefault();
      e.stopPropagation();
      this.suggestions = [];
    } else if (e.key === "Enter" || e.key === "Tab") {
      const choice = shown[this.active];
      const typed = this.typing.trim();
      if (choice) {
        e.preventDefault();
        this.addPerson(choice);
      } else if (typed && ADDRESS.test(typed)) {
        if (e.key === "Enter") e.preventDefault();
        this.addPerson({ email: typed, name: null });
      }
    } else if (e.key === "Backspace" && !this.typing) {
      const last = this.draft?.people.at(-1);
      if (last) this.set("people", this.draft!.people.slice(0, -1));
    }
  }

  private async save(e: Event): Promise<void> {
    e.preventDefault();
    const d = this.draft;
    if (!d) return;
    let start = d.allDay
      ? fromInputs(d.date, "00:00")
      : fromInputs(d.date, d.startTime);
    let end = d.allDay ? addDays(start, 1) : fromInputs(d.date, d.endTime);
    if (end <= start) end = addDays(end, 1);
    if (d.allDay) {
      // All-day events are dates; send midnight UTC of the chosen day.
      const [y, m, day] = d.date.split("-").map(Number);
      start = Date.UTC(y ?? 1970, (m ?? 1) - 1, day ?? 1);
      end = start + DAY;
    }
    const before = d.id ? this.events.find((x) => x.id === d.id) : undefined;
    const body: Record<string, unknown> = {
      calendar: d.calendar || undefined,
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      summary: d.summary,
      start,
      end,
      allDay: d.allDay,
      location: d.location,
      description: d.description,
      attendees: this.people(),
      repeat: d.repeat,
      kind: d.kind,
      focus: d.kind === "focus",
      private: d.private,
      remind: d.remind,
    };
    // A call is made once (true) or taken away (false); an edit that does
    // not change it leaves it out, so the room stays as it is.
    if (!before || !!before.call !== d.call) body.call = d.call;
    this.busy = true;
    this.error = "";
    try {
      if (d.id) await call("PUT", `/calendar/events/${d.id}`, body);
      else await call("POST", "/calendar/events", body);
      this.editor.close();
      this.draft = null;
      if (!d.id) this.anchor = start;
      await this.load();
    } catch (err) {
      this.error =
        err instanceof ApiError
          ? err.message
          : t(this.localize, "couldNotSave");
    } finally {
      this.busy = false;
    }
  }

  private async removeEvent(event: CalEvent): Promise<void> {
    this.busy = true;
    try {
      await call("DELETE", `/calendar/events/${event.id}`);
      this.viewer.close();
      this.opened = null;
      await this.load();
    } catch (err) {
      this.error =
        err instanceof ApiError
          ? err.message
          : t(this.localize, "couldNotSave");
    } finally {
      this.busy = false;
    }
  }

  private async answer(event: CalEvent, answer: string): Promise<void> {
    this.busy = true;
    try {
      const done = await call<CalEvent>(
        "POST",
        `/calendar/events/${event.id}/rsvp`,
        { answer },
      );
      this.opened = { ...event, answer: done.answer };
      await this.load();
    } catch (err) {
      this.error =
        err instanceof ApiError
          ? err.message
          : t(this.localize, "couldNotSave");
    } finally {
      this.busy = false;
    }
  }

  // --- drawing ---

  override render() {
    const view = this.shownView;
    return html`${this.renderTop()}
      <div class="body ${view} ${this.side ? "side" : ""}">
        ${this.renderSide()}
        ${
          view === "day"
            ? html`<section class="agenda" aria-label=${this.rangeTitle()}>
                  ${this.renderAgenda()}
                </section>
                ${this.renderWeekAside()}`
            : html`<section class="grid" aria-label=${this.rangeTitle()}>
                ${view === "month" ? this.renderMonth() : this.renderDays()}
              </section>`
        }
      </div>
      ${this.renderEditor()} ${this.renderViewer()}`;
  }

  private rangeTitle(): string {
    const [from, to] = this.range();
    if (this.shownView === "day")
      return fmt(from, {
        weekday: "long",
        day: "numeric",
        month: "long",
        ...(new Date(from).getFullYear() === new Date(this.now).getFullYear()
          ? {}
          : { year: "numeric" }),
      });
    if (this.view === "month")
      return fmt(this.anchor, { month: "long", year: "numeric" });
    return this.weekTitle(from, to);
  }

  private weekTitle(from: number, to: number): string {
    return new Intl.DateTimeFormat(lang(), {
      day: "numeric",
      month: "short",
      year: "numeric",
    }).formatRange(new Date(from), new Date(addDays(to, -1)));
  }

  private renderTop() {
    const views: [View, CalendarKey][] = [
      ["day", "viewDay"],
      ...(this.narrow ? [] : ([["week", "viewWeek"]] as [View, CalendarKey][])),
      ["month", "viewMonth"],
    ];
    const day = this.shownView === "day";
    return html`<header class="top">
      <h1 class="range ${day ? "day" : ""}" aria-live="polite">${this.rangeTitle()}</h1>
      ${day ? html`<span class="summary">${this.summary(startOfDay(this.anchor))}</span>` : nothing}
      <button
        class="button phone"
        aria-expanded=${this.side ? "true" : "false"}
        @click=${() => (this.side = !this.side)}
      >
        ${t(this.localize, "calendars")}
      </button>
      <span class="steps">
      <button
        class="button nav"
        aria-label=${t(this.localize, "previous")}
        @click=${() => this.step(-1)}
      >
        <span aria-hidden="true">${document.dir === "rtl" ? "›" : "‹"}</span>
      </button>
      <button class="button go-today" @click=${() => this.go(this.view, Date.now())}>
        ${t(this.localize, "today")}
      </button>
      <button
        class="button nav"
        aria-label=${t(this.localize, "next")}
        @click=${() => this.step(1)}
      >
        <span aria-hidden="true">${document.dir === "rtl" ? "‹" : "›"}</span>
      </button>
      </span>
      <span class="spacer"></span>
      <div class="segment" role="group" aria-label=${t(this.localize, "view")}>
        ${views.map(([v, key]) => html`<button aria-pressed=${this.shownView === v ? "true" : "false"} @click=${() => this.go(v, this.anchor)}>${t(this.localize, key)}</button>`)}
      </div>
      <button
        class="button quick"
        aria-label=${this.narrow ? t(this.localize, "quickAdd") : nothing}
        @click=${() => this.newEvent(nextHalfHour(Date.now()))}
      >
        ${this.narrow ? html`<span aria-hidden="true">+</span>` : html`${t(this.localize, "quickAdd")}<kbd>Ctrl K</kbd>`}
      </button>
    </header>`;
  }

  /** The calendars to show, with their colour (a checkbox each). */
  private renderCalendars() {
    return html`<fieldset class="cals">
      <legend>${t(this.localize, "calendars")}</legend>
      ${repeat(
        this.calendars,
        (c) => c.id,
        (c) =>
          html`<label
            ><input
              type="checkbox"
              .style=${`accent-color: ${this.color(c.id)}`}
              .checked=${!this.off.has(c.id)}
              @change=${() => this.toggle(c.id)}
            /><span>${c.name}</span></label
          >`,
      )}
    </fieldset>`;
  }

  /** The week's load: meetings, focus and free working hours, as a bar and in words. */
  private renderLoad(start: number, named: boolean) {
    const load = this.load7(start);
    const line = t(this.localize, "loadLine", {
      meetings: span(load.meetings),
      focus: span(load.focus),
      free: span(load.free),
    });
    return html`<div class="load">
      ${named ? html`<span class="name">${t(this.localize, "loadThisWeek")}</span>` : nothing}
      <div class="bar" aria-hidden="true">
        ${load.meetings ? html`<span class="meetings" .style=${`flex: ${load.meetings}`}></span>` : nothing}
        ${load.focus ? html`<span class="focus" .style=${`flex: ${load.focus}`}></span>` : nothing}
        <span class="free" .style=${`flex: ${load.free || (load.meetings + load.focus ? 0 : 1)}`}></span>
      </div>
      <p>${line}</p>
    </div>`;
  }

  /** "This week", or the week's dates when it is another week. */
  private weekName(start: number): string {
    return start === monday(this.now)
      ? t(this.localize, "thisWeek")
      : this.weekTitle(start, addDays(start, 7));
  }

  private renderSide() {
    const first = startOfMonth(this.anchor);
    const start = monday(first);
    const month = new Date(first).getMonth();
    const today = startOfDay(this.now);
    const [from, to] = this.range();
    const weeks: number[][] = [];
    for (let w = 0; w < 6; w++) {
      const row: number[] = [];
      for (let d = 0; d < 7; d++) row.push(addDays(start, w * 7 + d));
      if (w === 5 && new Date(row[0] ?? 0).getMonth() !== month) break;
      weeks.push(row);
    }
    const names = [0, 1, 2, 3, 4, 5, 6].map((i) =>
      fmt(addDays(start, i), { weekday: "narrow" }),
    );
    const week = monday(this.anchor);
    return html`<aside class="panel" aria-label=${t(this.localize, "calendars")}>
      <button class="button phone back" @click=${() => (this.side = false)}>
        <span aria-hidden="true">${document.dir === "rtl" ? "›" : "‹"}</span>
        ${t(this.localize, "back")}
      </button>
      <button
        class="new"
        @click=${() => this.newEvent(nextHalfHour(Date.now()))}
      >
        ${t(this.localize, "newEvent")}
      </button>
      <div class="mini">
        <h2>${fmt(first, { month: "long", year: "numeric" })}</h2>
        <table
          role="grid"
          aria-label=${fmt(first, { month: "long", year: "numeric" })}
        >
          <thead>
            <tr>
              ${names.map((n) => html`<th scope="col">${n}</th>`)}
            </tr>
          </thead>
          <tbody>
            ${weeks.map(
              (row) =>
                html`<tr>
                  ${row.map((day) =>
                    new Date(day).getMonth() !== month
                      ? html`<td></td>`
                      : html`<td>
                          <button
                            class="${day === today ? "today" : ""} ${day >= from && day < to && this.shownView !== "month" ? "shown" : ""}"
                            aria-label=${fmt(day, { day: "numeric", month: "long" })}
                            @click=${() => ((this.side = false), this.go(this.view === "month" ? "day" : this.view, day))}
                          >
                            ${new Date(day).getDate()}
                          </button>
                        </td>`,
                  )}
                </tr>`,
            )}
          </tbody>
        </table>
      </div>
      ${this.renderCalendars()}
      <section class="load-week" aria-labelledby="load-panel">
        <h2 class="label" id="load-panel">${this.weekName(week)}</h2>
        ${this.renderLoad(week, false)}
      </section>
    </aside>`;
  }

  /** Beside the day: this week (its days and load), what the colours mean, the calendars. */
  private renderWeekAside() {
    const start = monday(this.anchor);
    const today = startOfDay(this.now);
    const shownDay = startOfDay(this.anchor);
    const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
    const legend: [string, CalendarKey][] = [
      ["meeting", "legendMeetings"],
      ["focus", "focusTime"],
      ["deadline", "legendDeadlines"],
      ["room", "legendRooms"],
    ];
    return html`<aside class="week" aria-label=${this.weekName(start)}>
      <section aria-labelledby="this-week">
        <h2 class="label" id="this-week">${this.weekName(start)}</h2>
        <div class="strip" role="group" aria-labelledby="this-week">
          ${days.map((d) => {
            const weekday = new Date(d).getDay();
            return html`<button
              class="${d === today ? "today" : ""} ${weekday === 0 || weekday === 6 ? "weekend" : ""}"
              aria-pressed=${d === shownDay ? "true" : "false"}
              aria-current=${d === today ? "date" : nothing}
              aria-label=${fmt(d, { weekday: "long", day: "numeric", month: "long" })}
              @click=${() => this.go(this.view === "month" ? "day" : this.view, d)}
            >
              <small aria-hidden="true">${fmt(d, { weekday: "narrow" })}</small
              ><span aria-hidden="true">${new Date(d).getDate()}</span>
            </button>`;
          })}
        </div>
        ${this.renderLoad(start, true)}
      </section>
      <section aria-labelledby="colours">
        <h2 class="label" id="colours">${t(this.localize, "coloursMean")}</h2>
        <ul class="legend">
          ${legend.map(([kind, key]) => html`<li data-kind=${kind}>${t(this.localize, key)}</li>`)}
        </ul>
      </section>
      <section>${this.renderCalendars()}</section>
    </aside>`;
  }

  /** The day as a timeline: a time and a card per row, free gaps, the time now. */
  private renderAgenda() {
    const day = startOfDay(this.anchor);
    const rows = this.rows(day);
    const today = startOfDay(this.now);
    if (!rows.length)
      return html`<p class="quiet" role="status">${t(this.localize, "calendarEmpty")}</p>`;
    const nowAt = day === today ? rows.findIndex((r) => !r.allDay && r.start >= this.now) : -2;
    const nowRow = html`<li class="now-row">
      <span class="time" aria-hidden="true">${hm(this.now)}</span>
      <span class="line" aria-hidden="true"></span>
      <span class="sr">${t(this.localize, "nowAt", { time: hm(this.now) })}</span>
    </li>`;
    return html`<ol class="timeline" aria-label=${this.rangeTitle()}>
      ${rows.map((r, i) => html`${i === nowAt ? nowRow : nothing}${this.renderRow(r)}`)}
      ${nowAt === -1 ? nowRow : nothing}
    </ol>`;
  }

  private renderRow(r: Row) {
    const e = r.event;
    const classes = [
      "item",
      r.done ? "done" : "",
      r.declined ? "declined" : "",
      r.join ? "call" : "",
    ].join(" ");
    const title = r.href
      ? html`<a class="open" href=${r.href} dir="auto">${r.title}</a>`
      : html`<button
          type="button"
          class="open"
          dir="auto"
          @click=${() => (e ? this.open(e) : this.newEvent(r.start, Math.min(r.end, r.start + H)))}
        >
          ${r.title}
        </button>`;
    return html`<li>
      <span class="time">${r.allDay ? t(this.localize, "allDay") : hm(r.start)}</span>
      <div
        class=${classes}
        data-kind=${r.kind}
        .style=${e ? `--c: ${this.color(e.calendar)}` : ""}
      >
        <span class="dot" aria-hidden="true"></span>
        <span class="what">${title}<span class="meta" dir="auto">${r.meta}</span></span>
        ${r.join && !r.done ? html`<a class="join" href=${r.join}>${t(this.localize, "todayJoin")}<span class="sr">: ${r.title}</span></a>` : nothing}
        ${r.done ? html`<span class="state">${t(this.localize, "done")}</span>` : nothing}
      </div>
    </li>`;
  }

  private renderDays() {
    const [from] = this.range();
    const count = this.shownView === "day" ? 1 : 7;
    const days = Array.from({ length: count }, (_, i) => addDays(from, i));
    const today = startOfDay(this.now);
    const events = this.shown();
    return html`<div class="heads" .style=${`--days: ${count}`}>
        <div></div>
        ${days.map((d) => {
          const weekday = new Date(d).getDay();
          return html`<div class="${d === today ? "today" : ""} ${weekday === 0 || weekday === 6 ? "weekend" : ""}">
              <span class="day-name"><span>${fmt(d, { weekday: "short" })}</span
              ><b>${new Date(d).getDate()}</b></span>
              <span class="alldays"
                >${events.filter((e) => e.allDay && e.start < addDays(d, 1) + DAY / 2 && e.end > d + DAY / 2).map((e) => this.renderEvent(e, null))}</span
              >
            </div>`;
        })}
      </div>
      <div
        class="scroll"
        tabindex="0"
        role="region"
        aria-label=${count === 1 ? fmt(days[0]!, { weekday: "long", day: "numeric", month: "long" }) : `${fmt(days[0]!, { day: "numeric", month: "long" })} – ${fmt(days[count - 1]!, { day: "numeric", month: "long" })}`}
      >
        <div class="cols" .style=${`--days: ${count}`}>
          <div class="hours">
            ${Array.from({ length: 24 }, (_, h) => html`<div>${hm(addDays(from, 0) + h * 3_600_000)}</div>`)}
          </div>
          ${days.map((d) => {
            const mine = events.filter(
              (e) => !e.allDay && e.start < addDays(d, 1) && e.end > d,
            );
            return html`<div
              class="col ${d === today ? "today" : ""}"
              data-day=${d}
              @click=${(ev: MouseEvent) => this.clickColumn(ev, d)}
            >
              ${mine.map((e) => this.renderEvent(e, d))}
              ${d === today ? html`<div class="now" .style=${`inset-block-start: ${((this.now - d) / 3_600_000) * HOUR_PX}px`}></div>` : nothing}
            </div>`;
          })}
        </div>
      </div>`;
  }

  private clickColumn(ev: MouseEvent, day: number): void {
    if (ev.target !== ev.currentTarget) return;
    const box = (ev.currentTarget as HTMLElement).getBoundingClientRect();
    const hours = (ev.clientY - box.top) / HOUR_PX;
    const start = day + Math.floor(hours * 2) * 30 * 60_000;
    this.newEvent(start, start + 3_600_000);
  }

  private renderEvent(e: CalEvent, day: number | null) {
    const kind = kindOf(e);
    const classes = [
      "ev",
      e.end - e.start <= 30 * 60_000 ? "short" : "",
      kind === "focus" ? "focus" : "",
      e.answer === "NEEDS-ACTION" ? "waiting" : "",
      e.answer === "DECLINED" ? "declined" : "",
      day === null ? "allday" : "",
    ].join(" ");
    let style = `--c: ${this.color(e.calendar)};`;
    if (day !== null && this.view !== "month") {
      const top = Math.max(0, (e.start - day) / 3_600_000) * HOUR_PX;
      const bottom = Math.min(24, (e.end - day) / 3_600_000) * HOUR_PX;
      style += `inset-block-start: ${top}px; block-size: ${Math.max(22, bottom - top - 2)}px;`;
    }
    const long =
      e.end - e.start > 45 * 60_000 && day !== null && this.view !== "month";
    // Two lines of title, then the place (or the time when there is none).
    const place = e.location.trim();
    return html`<button
      class=${classes}
      data-kind=${kind}
      .style=${style}
      @click=${(ev: Event) => (ev.stopPropagation(), this.open(e))}
    >
      <strong dir="auto">${e.summary}</strong
      >${long ? html`<span dir="auto">${place || `${hm(e.start)}–${hm(e.end)}`}</span>` : nothing}
    </button>`;
  }

  private renderMonth() {
    const [from] = this.range();
    const month = new Date(this.anchor).getMonth();
    const events = this.shown();
    const today = startOfDay(this.now);
    return html`<div
        class="heads"
        .style=${"--days: 7; grid-template-columns: repeat(7, minmax(0, 1fr))"}
      >
        ${[0, 1, 2, 3, 4, 5, 6].map((i) => html`<div>${fmt(addDays(from, i), { weekday: "short" })}</div>`)}
      </div>
      <div class="month">
        ${Array.from({ length: 42 }, (_, i) => {
          const d = addDays(from, i);
          const mine = events
            .filter((e) => e.start < addDays(d, 1) && e.end > d)
            .slice(0, 4);
          return html`<div
            class=${new Date(d).getMonth() !== month ? "other" : ""}
          >
            <span class="n ${d === today ? "today" : ""}"
              >${new Date(d).getDate()}</span
            >
            ${mine.map((e) => this.renderEvent(e, d))}
          </div>`;
        })}
      </div>`;
  }

  /** A reminder's words: "15 minutes before", "At the start", "None". */
  private remindText(minutes: number | null): string {
    if (minutes === null) return t(this.localize, "remindNone");
    if (minutes === 0) return t(this.localize, "remindStart");
    if (minutes === 60) return t(this.localize, "remindHour");
    if (minutes === 1440) return t(this.localize, "remindDay");
    return t(this.localize, "remindMinutes", { count: minutes });
  }

  /** People invited, as chips, and the field to add more with suggestions. */
  private renderPeople(d: Draft) {
    const shown = this.suggestions;
    return html`<div class="field-people">
      <label class="field" for="people">${t(this.localize, "people")}</label>
      <div class="chips">
        ${d.people.map(
          (p) => html`<span class="chip" title=${p.email}>
            <span dir="auto">${p.name || p.email}</span>
            ${this.here[p.email] === false ? html`<span class="outside">${t(this.localize, "outside")}</span>` : nothing}
            <button
              type="button"
              aria-label=${t(this.localize, "removePerson", { who: p.name || p.email })}
              @click=${() => this.dropPerson(p)}
            >
              <span aria-hidden="true">×</span>
            </button>
          </span>`,
        )}
        <span class="entry">
          <input
            id="people"
            name="attendees"
            class="plain"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded=${shown.length ? "true" : "false"}
            aria-controls="people-list"
            aria-activedescendant=${shown.length ? `person-${this.active}` : nothing}
            autocomplete="off"
            placeholder=${t(this.localize, "addPeople")}
            .value=${this.typing}
            @input=${(e: InputEvent) => this.onTyping(e)}
            @keydown=${(e: KeyboardEvent) => this.onPeopleKey(e)}
            @blur=${() => {
              const typed = this.typing.trim();
              if (ADDRESS.test(typed)) this.addPerson({ email: typed, name: null });
              window.setTimeout(() => (this.suggestions = []), 150);
            }}
          />
          ${
            shown.length
              ? html`<ul id="people-list" role="listbox" aria-label=${t(this.localize, "suggestions")}>
                  ${shown.map(
                    (p, i) => html`<li
                      id="person-${i}"
                      role="option"
                      aria-selected=${i === this.active ? "true" : "false"}
                      @mousedown=${(e: Event) => (e.preventDefault(), this.addPerson(p))}
                    >
                      <span dir="auto">${p.name || p.email}</span>
                      <small dir="auto">${p.email}${this.here[p.email] === false ? ` · ${t(this.localize, "outside")}` : ""}</small>
                    </li>`,
                  )}
                </ul>`
              : nothing
          }
        </span>
      </div>
    </div>`;
  }

  /** Times that work for everyone known here, across the next weekdays. */
  private renderFind(d: Draft) {
    const people = this.people();
    // Nothing until the first answer: "no time" is said only when it is so.
    if (!people.length || d.allDay || !this.found) return nothing;
    const known = 1 + people.filter((p) => this.here[p] === true).length;
    const chosen = fromInputs(d.date, d.startTime);
    return html`<section class="find" aria-labelledby="find-time">
      <h3 id="find-time">
        ${this.times.length ? t(this.localize, "findTimeAll", { count: known }) : t(this.localize, "noTimesSoon")}
      </h3>
      <div class="times">
        ${this.times.map(
          (time) => html`<button
            type="button"
            aria-pressed=${time === chosen ? "true" : "false"}
            @click=${() => this.pick(time)}
          >
            ${fmt(time, { weekday: "short" })} ${hm(time)}
          </button>`,
        )}
      </div>
    </section>`;
  }

  private renderEditor() {
    const d = this.draft;
    const canCall = !this.apps || this.apps.has("chat") || !!d?.call;
    const reminds = d && !REMINDS.includes(d.remind) ? [...REMINDS, d.remind] : REMINDS;
    return html`<dialog
      class="editor"
      aria-label=${d?.id ? t(this.localize, "editEvent") : t(this.localize, "newEvent")}
      @close=${() => (this.draft = null)}
    >
      ${
        d
          ? html`<form @submit=${this.save}>
              <div class="head">
                <h2>
                  ${d.id ? t(this.localize, "editEvent") : t(this.localize, "newEvent")}
                </h2>
                <button
                  type="button"
                  class="button x"
                  aria-label=${t(this.localize, "close")}
                  @click=${() => this.editor.close()}
                >
                  <span aria-hidden="true">×</span>
                </button>
              </div>
              <label class="sr" for="summary">${t(this.localize, "eventTitle")}</label>
              <input
                id="summary"
                class="title"
                name="summary"
                required
                maxlength="300"
                dir="auto"
                .value=${d.summary}
                @input=${(e: Event) => this.set("summary", (e.target as HTMLInputElement).value)}
              />
              <fieldset class="kinds">
                <legend>${t(this.localize, "kind")}</legend>
                ${KINDS.map(
                  (k) => html`<label data-kind=${k}
                    ><input
                      type="radio"
                      name="kind"
                      value=${k}
                      .checked=${d.kind === k}
                      @change=${() => this.set("kind", k)}
                    />${t(this.localize, KIND_KEYS[k])}</label
                  >`,
                )}
              </fieldset>
              <div class="when ${d.allDay ? "all-day" : ""}">
                <label class="field"
                  >${t(this.localize, "date")}<input
                    type="date"
                    required
                    .value=${d.date}
                    @input=${(e: Event) => this.set("date", (e.target as HTMLInputElement).value)}
                /></label>
                ${
                  d.allDay
                    ? nothing
                    : html`<label class="field"
                          >${t(this.localize, "starts")}<input
                            class="clock"
                            required
                            inputmode="numeric"
                            pattern="([01][0-9]|2[0-3]):[0-5][0-9]"
                            maxlength="5"
                            placeholder="09:00"
                            autocomplete="off"
                            list="clock-times"
                            .value=${d.startTime}
                            @input=${(e: Event) => this.set("startTime", (e.target as HTMLInputElement).value)}
                        /></label>
                        <label class="field"
                          >${t(this.localize, "ends")}<input
                            class="clock"
                            required
                            inputmode="numeric"
                            pattern="([01][0-9]|2[0-3]):[0-5][0-9]"
                            maxlength="5"
                            placeholder="09:00"
                            autocomplete="off"
                            list="clock-times"
                            .value=${d.endTime}
                            @input=${(e: Event) => this.set("endTime", (e.target as HTMLInputElement).value)}
                        /></label>
                        <datalist id="clock-times">
                          ${CLOCK.map((time) => html`<option value=${time}></option>`)}
                        </datalist>`
                }
              </div>
              <label class="field"
                >${t(this.localize, "location")}<input
                  .value=${d.location}
                  maxlength="1000"
                  dir="auto"
                  @input=${(e: Event) => this.set("location", (e.target as HTMLInputElement).value)}
              /></label>
              ${this.renderPeople(d)}
              ${this.renderFind(d)}
              <div class="extras">
                ${
                  canCall
                    ? html`<label class="check"
                        ><input
                          type="checkbox"
                          name="call"
                          .checked=${d.call}
                          @change=${(e: Event) => this.set("call", (e.target as HTMLInputElement).checked)}
                        />${t(this.localize, "addCall")}</label
                      >`
                    : nothing
                }
                <span class="remind">
                  <label for="remind">${t(this.localize, "remind")}</label>
                  <select
                    id="remind"
                    class="input"
                    @change=${(e: Event) => {
                      const v = (e.target as HTMLSelectElement).value;
                      this.set("remind", v === "" ? null : Number(v));
                    }}
                  >
                    ${reminds.map((m) => html`<option value=${m === null ? "" : String(m)} ?selected=${m === d.remind}>${this.remindText(m)}</option>`)}
                  </select>
                </span>
              </div>
              <label class="field"
                >${t(this.localize, "description")}<textarea
                  class="input"
                  rows="3"
                  dir="auto"
                  .value=${d.description}
                  @input=${(e: Event) => this.set("description", (e.target as HTMLTextAreaElement).value)}
                ></textarea>
              </label>
              <details class="more">
                <summary>${t(this.localize, "more")}</summary>
                <div>
                  <div class="row">
                    <label class="check"
                      ><input
                        type="checkbox"
                        .checked=${d.allDay}
                        @change=${(e: Event) => this.set("allDay", (e.target as HTMLInputElement).checked)}
                      />${t(this.localize, "allDay")}</label
                    >
                    <label class="check"
                      ><input
                        type="checkbox"
                        .checked=${d.private}
                        @change=${(e: Event) => this.set("private", (e.target as HTMLInputElement).checked)}
                      />${t(this.localize, "private")}</label
                    >
                  </div>
                  <div class="row">
                    <label class="field"
                      >${t(this.localize, "calendarField")}
                      <select
                        class="input"
                        .value=${d.calendar}
                        @change=${(e: Event) => this.set("calendar", (e.target as HTMLSelectElement).value)}
                      >
                        ${this.calendars.map((c) => html`<option value=${c.id} ?selected=${c.id === d.calendar}>${c.name}</option>`)}
                      </select></label
                    >
                    <label class="field"
                      >${t(this.localize, "repeat")}
                      <select
                        class="input"
                        .value=${d.repeat}
                        @change=${(e: Event) => this.set("repeat", (e.target as HTMLSelectElement).value)}
                      >
                        ${REPEATS.map((r) => html`<option value=${r} ?selected=${r === d.repeat}>${t(this.localize, REPEAT_KEYS[r])}</option>`)}
                      </select></label
                    >
                  </div>
                </div>
              </details>
              ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
              <div class="actions">
                <button
                  type="button"
                  class="button"
                  @click=${() => this.editor.close()}
                >
                  ${t(this.localize, "cancel")}
                </button>
                <button class="button primary" ?disabled=${this.busy}>
                  ${this.people().length ? t(this.localize, "saveInvite") : t(this.localize, "save")}
                </button>
              </div>
            </form>`
          : nothing
      }
    </dialog>`;
  }

  private renderViewer() {
    const e = this.opened;
    const answers: [string, CalendarKey][] = [
      ["accepted", "accept"],
      ["tentative", "maybe"],
      ["declined", "decline"],
    ];
    const join = e ? joinOf(e) : null;
    return html`<dialog
      class="viewer"
      aria-label=${e?.summary ?? ""}
      @close=${() => (this.opened = null)}
    >
      ${
        e
          ? html`<form method="dialog">
              <h2>${e.summary}</h2>
              <div class="detail">
                <p>${t(this.localize, KIND_KEYS[e.call ? "call" : kindOf(e)])} · ${e.allDay ? fmt(e.start, { weekday: "long", day: "numeric", month: "long" }) : `${fmt(e.start, { weekday: "long", day: "numeric", month: "long" })} · ${hm(e.start)}–${hm(e.end)}`}</p>
                ${e.location && e.location.trim() !== join ? html`<p>${e.location}</p>` : nothing}
                ${e.description ? html`<p>${e.description}</p>` : nothing}
                ${e.remind !== null && e.remind !== undefined ? html`<p>${t(this.localize, "remind")}: ${this.remindText(e.remind)}</p>` : nothing}
                ${e.organizer && !e.mine ? html`<p>${t(this.localize, "invitedBy", { who: e.organizer })}</p>` : nothing}
              </div>
              ${
                e.attendees.length
                  ? html`<ul
                      class="people"
                      aria-label=${t(this.localize, "attendees")}
                    >
                      ${e.attendees.map((a) => html`<li>${a.name || a.email}<span>${t(this.localize, ANSWER_KEYS[a.answer] ?? "answerWaiting")}</span></li>`)}
                    </ul>`
                  : nothing
              }
              ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
              <div class="actions">
                ${join ? html`<a class="button start" href=${join}>${t(this.localize, "todayJoin")}</a>` : nothing}
                ${
                  e.mine
                    ? html`<button
                          type="button"
                          class="button ${join ? "" : "start"}"
                          ?disabled=${this.busy}
                          @click=${() => this.removeEvent(e)}
                        >
                          ${t(this.localize, "delete")}
                        </button>
                        <button
                          type="button"
                          class="button primary"
                          @click=${() => this.edit(e)}
                        >
                          ${t(this.localize, "edit")}
                        </button>`
                    : html`<span class="${join ? "" : "start"} hint"
                          >${t(this.localize, "yourAnswer")}:
                          ${t(this.localize, ANSWER_KEYS[e.answer ?? "NEEDS-ACTION"] ?? "answerWaiting")}</span
                        >
                        ${answers.map(([a, key]) => html`<button type="button" class="button ${e.answer === a.toUpperCase() ? "primary" : ""}" ?disabled=${this.busy} @click=${() => this.answer(e, a)}>${t(this.localize, key)}</button>`)}`
                }
                <button class="button">${t(this.localize, "close")}</button>
              </div>
            </form>`
          : nothing
      }
    </dialog>`;
  }
}
