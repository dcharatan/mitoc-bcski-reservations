import {
  availability,
  formatRange,
  formatSize,
  hasFrameBindings,
  type Availability,
  type DateRange,
  type GearItem,
  type GearKind,
} from "@bcski/shared";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Fact } from "./ui.tsx";

/** Every word has to appear somewhere in the gear number, model, type or size. */
export function matchesSearch(item: GearItem, search: string): boolean {
  const haystack = `${item.id} ${item.model} ${item.typeName} ${item.size} ${formatSize(item)}`.toLowerCase();
  return search
    .toLowerCase()
    .split(/\s+/)
    .every((word) => haystack.includes(word));
}

const CONDITION_LABEL = { broken: "Broken", retired: "Retired" };

interface GearLineProps {
  item: GearItem;
  note?: ReactNode;
  /** Only open the details from the photo, for when clicking the text does something else. */
  photoOnly?: boolean;
  children?: ReactNode;
}

export function GearLine({ item, note, photoOnly, children }: GearLineProps) {
  const [open, setOpen] = useState(false);
  const photo = item.picture ? (
    <img src={item.picture} alt="" loading="lazy" />
  ) : (
    <span className="no-picture" aria-hidden />
  );
  const text = (
    <span className="gear-text">
      <span>
        <strong>{item.id}</strong> <span className="size">{formatSize(item)}</span>
      </span>
      <span className="model">
        {item.model}
        {hasFrameBindings(item) && (
          <>
            {/* A space rather than a margin, so the pill lines up with the text when it wraps. */}{" "}
            <span className="badge warning">Frame Binding (Heavy!)</span>
          </>
        )}
      </span>
      {note}
    </span>
  );
  return (
    <div className="gear">
      <button
        type="button"
        className="gear-open"
        aria-haspopup="dialog"
        aria-label={photoOnly ? `Photo and details of ${item.id}` : undefined}
        onClick={() => setOpen(true)}
      >
        {photo}
        {!photoOnly && text}
      </button>
      {photoOnly && text}
      {children}
      {open && <GearDialog item={item} onClose={() => setOpen(false)} />}
    </div>
  );
}

/** A gear number that opens its details. */
export function GearLink({ item }: { item: GearItem }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="link" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <strong>{item.id}</strong>
      </button>
      {open && <GearDialog item={item} onClose={() => setOpen(false)} />}
    </>
  );
}

function GearDialog({ item, onClose }: { item: GearItem; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  const { condition } = item;
  const reservations = item.reservations.toSorted((a, b) => a.start.localeCompare(b.start));

  // Rendered outside the page, because it may be opened from inside a label or a form.
  return createPortal(
    <dialog
      ref={ref}
      className="gear-dialog"
      aria-label={`${item.id}, ${item.model}`}
      onClose={onClose}
      // The contents cover the dialog, so this is a click on the backdrop.
      onClick={(e) => e.target === e.currentTarget && e.currentTarget.close()}
    >
      <div>
        <div className="title">
          <h2>
            {item.id} · {formatSize(item)}
          </h2>
          <button type="button" onClick={() => ref.current?.close()}>
            Close
          </button>
        </div>
        {item.picture ? (
          <img src={item.picture} alt={`${item.id}, ${item.model}`} />
        ) : (
          <p className="muted">There's no photo of this in the gear database.</p>
        )}
        <dl className="facts">
          {condition !== "usable" && (
            <Fact label="Condition" wide>
              {CONDITION_LABEL[condition]}, so it can't be reserved
            </Fact>
          )}
          <Fact label="Model" wide>
            {item.model}
          </Fact>
          <Fact label="Type" wide>
            {item.typeName}
          </Fact>
          {item.deposit !== null && (
            <Fact label="Deposit" wide>
              ${item.deposit}
            </Fact>
          )}
          <Fact label="Reserved" wide>
            {item.checkedOut && <div>Checked out right now</div>}
            {reservations.map((r) => (
              <div key={r.start + r.end}>
                {formatRange(r)}
                {r.mine && " (by you)"}
              </div>
            ))}
            {!item.checkedOut && reservations.length === 0 && "No upcoming reservations"}
          </Fact>
        </dl>
      </div>
    </dialog>,
    document.body,
  );
}

const AVAILABILITY_LABEL: Record<Availability, string> = {
  available: "Available",
  reserved: "Reserved",
  "reserved-by-you": "Reserved by you",
  "checked-out": "Checked out",
};

export const AvailabilityNote = ({ state, suffix = "" }: { state: Availability; suffix?: string }) => (
  <span className={`availability ${state}`}>
    {AVAILABILITY_LABEL[state]}
    {suffix}
  </span>
);

/** How an item is doing over a period, if it's in use at all. */
export const GearState = ({ item, period, today }: { item: GearItem; period: DateRange; today: string }) =>
  item.condition === "usable" ? (
    <AvailabilityNote state={availability(item, period, today)} />
  ) : (
    <span className="availability unusable">{CONDITION_LABEL[item.condition]}</span>
  );

/** The items that fit the renter, best first, or what to fill in to find out. */
export type Recommendation = { heading: string; ids: string[] } | { missing: string };

interface RankerProps {
  kind: GearKind;
  inventory: GearItem[];
  ranking: string[];
  onChange: (ranking: string[]) => void;
  hold: DateRange | null;
  today: string;
  recommended: Recommendation;
}

/** Pick specific items and put them in order of preference. */
export function GearRanker({ kind, inventory, ranking, onChange, hold, today, recommended }: RankerProps) {
  const [search, setSearch] = useState("");
  const options = inventory.filter((g) => g.kind === kind);
  const byId = new Map(options.map((g) => [g.id, g]));
  const rest = options.filter((g) => !ranking.includes(g.id) && matchesSearch(g, search));
  const recommendedIds = "ids" in recommended ? recommended.ids : [];
  const top = recommendedIds.flatMap((id) => rest.filter((g) => g.id === id));
  const others = rest.filter((g) => !recommendedIds.includes(g.id));
  // While searching, only show the recommendations that match.
  const showRecommended = !search || top.length > 0;

  const move = (from: number, to: number) => {
    const next = [...ranking];
    next.splice(to, 0, ...next.splice(from, 1));
    onChange(next);
  };
  const warning = (item: GearItem) => {
    const state = hold ? availability(item, hold, today) : "available";
    return state === "available" ? null : <AvailabilityNote state={state} suffix=" on your dates" />;
  };
  const choice = (item: GearItem) => (
    <li key={item.id}>
      <GearLine item={item} note={warning(item)}>
        <button type="button" aria-label={`Add ${item.id}`} onClick={() => onChange([...ranking, item.id])}>
          Add
        </button>
      </GearLine>
    </li>
  );

  return (
    <div className="ranker">
      <p className="note">
        {hold
          ? `Reserved items are flagged for ${formatRange(hold)}. You can still rank them in case they free up.`
          : "Choose your dates above to see which items are already reserved."}
      </p>
      {ranking.length > 0 && (
        <ol>
          {ranking.map((id, i) => {
            const item = byId.get(id);
            const controls = (
              <div className="rank-controls">
                <button type="button" aria-label={`Move ${id} up`} disabled={i === 0} onClick={() => move(i, i - 1)}>
                  ↑
                </button>
                <button
                  type="button"
                  aria-label={`Move ${id} down`}
                  disabled={i === ranking.length - 1}
                  onClick={() => move(i, i + 1)}
                >
                  ↓
                </button>
                <button
                  type="button"
                  aria-label={`Remove ${id}`}
                  onClick={() => onChange(ranking.filter((other) => other !== id))}
                >
                  ×
                </button>
              </div>
            );
            return (
              <li key={id}>
                <span className="rank">{i + 1}</span>
                {item ? (
                  <GearLine item={item} note={warning(item)}>
                    {controls}
                  </GearLine>
                ) : (
                  <div className="gear">
                    <div className="gear-text">
                      <strong>{id}</strong>
                      <span className="availability reserved">No longer available</span>
                    </div>
                    {controls}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}
      <input
        type="search"
        placeholder="Search by number, model or size"
        aria-label="Search gear to add"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
      />
      <div className="choices">
        {showRecommended && (
          <>
            <h3>{"ids" in recommended ? recommended.heading : "Recommended"}</h3>
            {"missing" in recommended ? (
              <p className="muted">{recommended.missing}</p>
            ) : top.length > 0 ? (
              <ul>{top.map(choice)}</ul>
            ) : (
              <p className="muted">
                {recommendedIds.length > 0 ? "You've added all of them." : "Nothing is in that range."}
              </p>
            )}
            <h3>Everything else</h3>
          </>
        )}
        <ul>
          {others.map(choice)}
          {others.length === 0 && <li className="muted">{search ? "Nothing else matches." : "Nothing else."}</li>}
        </ul>
      </div>
    </div>
  );
}
