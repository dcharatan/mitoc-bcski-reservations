import {
  availability,
  formatRange,
  formatSize,
  type Availability,
  type DateRange,
  type GearItem,
  type GearKind,
} from "@bcski/shared";
import { useState, type ReactNode } from "react";

/** Every word has to appear somewhere in the gear number, model, type or size. */
export function matchesSearch(item: GearItem, search: string): boolean {
  const haystack = `${item.id} ${item.model} ${item.typeName} ${item.size} ${formatSize(item)}`.toLowerCase();
  return search
    .toLowerCase()
    .split(/\s+/)
    .every((word) => haystack.includes(word));
}

export function GearLine({ item, note, children }: { item: GearItem; note?: ReactNode; children?: ReactNode }) {
  return (
    <div className="gear">
      {item.picture ? <img src={item.picture} alt="" loading="lazy" /> : <div className="no-picture" aria-hidden />}
      <div className="gear-text">
        <div>
          <strong>{item.id}</strong> <span className="size">{formatSize(item)}</span>
        </div>
        <div className="model">{item.model}</div>
        {note}
      </div>
      {children}
    </div>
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

interface RankerProps {
  kind: GearKind;
  inventory: GearItem[];
  ranking: string[];
  onChange: (ranking: string[]) => void;
  hold: DateRange | null;
  today: string;
}

/** Pick specific items and put them in order of preference. */
export function GearRanker({ kind, inventory, ranking, onChange, hold, today }: RankerProps) {
  const [search, setSearch] = useState("");
  const options = inventory.filter((g) => g.kind === kind);
  const byId = new Map(options.map((g) => [g.id, g]));
  const rest = options.filter((g) => !ranking.includes(g.id) && matchesSearch(g, search));

  const move = (from: number, to: number) => {
    const next = [...ranking];
    next.splice(to, 0, ...next.splice(from, 1));
    onChange(next);
  };
  const warning = (item: GearItem) => {
    const state = hold ? availability(item, hold, today) : "available";
    return state === "available" ? null : <AvailabilityNote state={state} suffix=" on your dates" />;
  };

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
      <ul className="choices">
        {rest.map((item) => (
          <li key={item.id}>
            <GearLine item={item} note={warning(item)}>
              <button type="button" aria-label={`Add ${item.id}`} onClick={() => onChange([...ranking, item.id])}>
                Add
              </button>
            </GearLine>
          </li>
        ))}
        {rest.length === 0 && <li className="muted">Nothing else matches.</li>}
      </ul>
    </div>
  );
}
