import {
  addDays,
  describeItems,
  formatDate,
  formatRange,
  KIND_LABEL,
  today,
  utilization,
  weekday,
  type AdminRequestDto,
  type CalendarDto,
  type GearKind,
} from "@bcski/shared";
import { useRef, useState, type KeyboardEvent } from "react";
import { useCalendar, useGear } from "../lib/api.ts";
import { GearLink } from "./gear.tsx";
import { ErrorNotice, Loading, Notice, StatusBadge } from "./ui.tsx";

const KINDS = ["ski", "splitboard", "boot"] as const;
const LEVELS = [0, 1, 2, 3, 4] as const;
const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const ARROWS: Record<string, number> = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 };

interface Props {
  requests: AdminRequestDto[];
  onOpenRequest: (id: number) => void;
}

export function SeasonCalendar({ requests, onOpenRequest }: Props) {
  const { data, error } = useCalendar();
  return (
    <section className="card utilization" aria-label="Gear utilization">
      <ErrorNotice error={error} />
      {data ? <Calendar calendar={data} requests={requests} onOpenRequest={onOpenRequest} /> : !error && <Loading />}
    </section>
  );
}

function Calendar({ calendar, requests, onOpenRequest }: Props & { calendar: CalendarDto }) {
  const [kind, setKind] = useState<GearKind | "all">("all");
  const [selected, setSelected] = useState<string | null>(null);
  const [pointed, setPointed] = useState<string | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const now = today();
  const { start, end } = calendar;

  const firstSunday = addDays(start, -weekday(start));
  const weeks: string[] = [];
  for (let sunday = firstSunday; sunday <= end; sunday = addDays(sunday, 7)) weeks.push(sunday);
  const inSeason = (day: string) => day >= start && day <= end;

  const use = (day: string) => utilization(calendar, day, kind === "all" ? KINDS : [kind]);
  const describe = (day: string) => {
    const { reserved, total, share } = use(day);
    return `${formatDate(day)}: ${reserved} of ${total} reserved (${Math.round(share * 100)}%)`;
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const from = (e.target as HTMLElement).dataset.day;
    const step = ARROWS[e.key];
    if (!from || !step) return;
    e.preventDefault();
    const to = addDays(from, step);
    if (inSeason(to)) gridRef.current?.querySelector<HTMLElement>(`[data-day="${to}"]`)?.focus();
  };
  const tabStop = selected ?? (inSeason(now) ? now : start);
  const shown = pointed ?? selected;

  return (
    <>
      <div className="calendar-head">
        <h2>Gear Utilization</h2>
        <select aria-label="Gear to count" value={kind} onChange={(e) => setKind(e.target.value as GearKind | "all")}>
          <option value="all">All gear</option>
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {KIND_LABEL[k]}
            </option>
          ))}
        </select>
      </div>
      {!calendar.complete && (
        <Notice kind="warning">The gear database left out some approvals, so there may be more than this.</Notice>
      )}
      <div
        ref={gridRef}
        className="calendar"
        style={{ gridTemplateColumns: `max-content repeat(${weeks.length}, var(--day))` }}
        onKeyDown={onKeyDown}
        onPointerLeave={() => setPointed(null)}
        onBlur={() => setPointed(null)}
      >
        {DAY_LABELS.map((label, day) => (
          <span key={label} className="calendar-label" style={{ gridColumn: 1, gridRow: day + 2 }}>
            {label}
          </span>
        ))}
        {weeks.map((sunday, week) => {
          const month = sunday.slice(0, 7);
          const isNew = week === 0 || weeks[week - 1]!.slice(0, 7) !== month;
          return (
            isNew && (
              <span key={month} className="calendar-label" style={{ gridColumn: `${week + 2} / span 3`, gridRow: 1 }}>
                {formatDate(sunday).split(" ")[1]}
              </span>
            )
          );
        })}
        {weeks.flatMap((sunday, week) =>
          [0, 1, 2, 3, 4, 5, 6].map((offset) => {
            const day = addDays(sunday, offset);
            if (!inSeason(day)) return null;
            return (
              <button
                key={day}
                type="button"
                data-day={day}
                className={`day level-${Math.ceil(use(day).share * 4)}${day === now ? " today" : ""}`}
                style={{ gridColumn: week + 2, gridRow: offset + 2 }}
                aria-label={describe(day)}
                aria-pressed={day === selected}
                tabIndex={day === tabStop ? 0 : -1}
                onPointerEnter={(e) => e.pointerType === "mouse" && setPointed(day)}
                onFocus={() => setPointed(day)}
                onClick={() => setSelected(day === selected ? null : day)}
              />
            );
          }),
        )}
      </div>
      <div className="calendar-foot">
        <span className="legend">
          0%
          {LEVELS.map((level) => (
            <i key={level} className={`day level-${level}`} />
          ))}
          100%
        </span>
        <span>{shown ? describe(shown) : "Choose a day to see its reservations."}</span>
      </div>
      {selected && (
        <Day
          day={selected}
          calendar={calendar}
          requests={requests}
          onOpenRequest={onOpenRequest}
          onStep={(by) => inSeason(addDays(selected, by)) && setSelected(addDays(selected, by))}
        />
      )}
    </>
  );
}

interface DayProps extends Props {
  day: string;
  calendar: CalendarDto;
  onStep: (by: number) => void;
}

function Day({ day, calendar, requests, onOpenRequest, onStep }: DayProps) {
  const gear = useGear();
  const reservations = calendar.reservations.filter((r) => r.start <= day && r.end >= day);
  const pending = requests.filter(
    ({ status, details: { hold } }) =>
      (status === "requested" || status === "info_required") && hold.start <= day && hold.end >= day,
  );
  const openButton = (id: number) => (
    <button type="button" className="link" onClick={() => onOpenRequest(id)}>
      Request #{id}
    </button>
  );

  return (
    <div className="day-panel">
      <div className="calendar-head">
        <h3>
          {formatDate(day)}, {day.slice(0, 4)}
        </h3>
        <div className="rank-controls">
          <button type="button" aria-label="Previous day" disabled={day === calendar.start} onClick={() => onStep(-1)}>
            ←
          </button>
          <button type="button" aria-label="Next day" disabled={day === calendar.end} onClick={() => onStep(1)}>
            →
          </button>
        </div>
      </div>
      {reservations.length + pending.length === 0 && <p className="muted">Nothing is reserved.</p>}
      <ul className="day-list">
        {reservations.map((r) => {
          const request = requests.find((other) => other.id === r.requestId);
          return (
            <li key={r.id}>
              <div className="calendar-head">
                <span>
                  <strong>{r.renter}</strong>
                  {request?.details.renterName && ` for ${request.details.renterName}`} · {formatRange(r)}
                </span>
                {r.requestId === null ? <span className="badge">Manual</span> : <StatusBadge status="approved" />}
              </div>
              <div>
                {r.items.map((item, i) => {
                  const known = gear.data?.items.find((g) => g.id === item.id);
                  return (
                    <span key={i}>
                      {i > 0 && ", "}
                      {known ? <GearLink item={known} /> : item.id ? item.label : `${item.quantity} × ${item.label}`}
                    </span>
                  );
                })}
                {r.requestId !== null && <> · {openButton(r.requestId)}</>}
              </div>
              {r.requestId === null && r.note && <div className="muted">{r.note}</div>}
            </li>
          );
        })}
        {pending.map((r) => (
          <li key={`request-${r.id}`}>
            <div className="calendar-head">
              <span>
                <strong>{r.requester.name}</strong>
                {r.details.renterName && ` for ${r.details.renterName}`} · {formatRange(r.details.hold)}
              </span>
              <StatusBadge status={r.status} />
            </div>
            <div>
              {describeItems(r.details)} · {openButton(r.id)}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
