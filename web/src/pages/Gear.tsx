import { availability, KIND_LABEL, today, type GearItem, type ItemKind } from "@bcski/shared";
import { useState } from "react";
import { GearLine, GearState, matchesSearch } from "../components/gear.tsx";
import { Check, ErrorNotice, Loading, Notice } from "../components/ui.tsx";
import { useGear, useRetiredGear } from "../lib/api.ts";

const KINDS = ["ski", "splitboard", "boot", "skins"] as const;
const sizeOf = (item: GearItem) => (item.kind === "boot" ? item.mondo : item.lengthCm);

export function GearPage() {
  const gear = useGear();
  const now = today();
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState<ItemKind | "all">("all");
  const [min, setMin] = useState<number | null>(null);
  const [max, setMax] = useState<number | null>(null);
  const [date, setDate] = useState(now);
  const [onlyAvailable, setOnlyAvailable] = useState(false);
  const [showBroken, setShowBroken] = useState(true);
  const [showRetired, setShowRetired] = useState(false);
  const retired = useRetiredGear(showRetired);

  if (gear.error && !gear.data) return <ErrorNotice error={gear.error} />;
  if (!gear.data) return <Loading />;

  const day = { start: date || now, end: date || now };
  const listed = [
    ...gear.data.items,
    ...(showBroken ? gear.data.broken : []),
    ...((showRetired && retired.data) || []),
  ].sort(
    (a, b) =>
      KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) ||
      (sizeOf(a) ?? Infinity) - (sizeOf(b) ?? Infinity) ||
      a.id.localeCompare(b.id),
  );
  const ofKind = listed.filter((item) => kind === "all" || item.kind === kind);
  const sizes = [...new Set(ofKind.map(sizeOf).filter((s) => s !== null))].sort((a, b) => a - b);
  const unit = kind === "boot" ? "" : " cm";
  const shown = ofKind.filter((item) => {
    if (!matchesSearch(item, search)) return false;
    if (onlyAvailable && (item.condition !== "usable" || availability(item, day, now) !== "available")) return false;
    if (kind === "all" || (min === null && max === null)) return true;
    const size = sizeOf(item);
    return size !== null && size >= (min ?? 0) && size <= (max ?? Infinity);
  });

  const sizeSelect = (label: string, any: string, value: number | null, onChange: (n: number | null) => void) => (
    <label>
      {label}
      <select value={value ?? ""} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
        <option value="">{any}</option>
        {sizes.map((size) => (
          <option key={size} value={size}>
            {size}
            {unit}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <>
      {gear.data.stale && (
        <Notice kind="warning">
          The gear database can't be reached. This list is from {new Date(gear.data.fetchedAt).toLocaleString()}.
        </Notice>
      )}
      <div className="filters">
        <input
          type="search"
          placeholder="Search by number, model or size"
          aria-label="Search gear"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <div className="filter-row">
          <label>
            Type
            <select
              value={kind}
              onChange={(e) => {
                setKind(e.target.value as ItemKind | "all");
                setMin(null);
                setMax(null);
              }}
            >
              <option value="all">All gear</option>
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {KIND_LABEL[k]}
                </option>
              ))}
            </select>
          </label>
          {kind !== "all" && (
            <>
              {sizeSelect(kind === "boot" ? "Smallest (Mondo)" : "Shortest", "Any", min, setMin)}
              {sizeSelect(kind === "boot" ? "Largest (Mondo)" : "Longest", "Any", max, setMax)}
            </>
          )}
          <label>
            Availability on
            <input type="date" min={now} value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
        </div>
        <div className="filter-foot">
          <div className="options inline">
            <Check checked={onlyAvailable} onChange={setOnlyAvailable}>
              Only show what's available that day
            </Check>
            <Check checked={showBroken} onChange={setShowBroken}>
              Show broken
            </Check>
            <Check checked={showRetired} onChange={setShowRetired}>
              Show retired
            </Check>
          </div>
          <span className="muted" aria-live="polite">
            {shown.length} {shown.length === 1 ? "item" : "items"}
          </span>
        </div>
      </div>
      <ErrorNotice error={retired.error} />
      {showRetired && retired.isPending && <Loading />}
      <ul className="gear-list">
        {shown.map((item) => (
          <li key={item.id}>
            <GearLine item={item}>
              <GearState item={item} period={day} today={now} />
            </GearLine>
          </li>
        ))}
      </ul>
    </>
  );
}
