import {
  describeBootPref,
  describeSkiPref,
  formatHeight,
  formatRange,
  formatSize,
  formatWeight,
  GENDER_LABEL,
  type AssignedGear,
  type GearItem,
  type RequestDetails,
  type RequestDto,
} from "@bcski/shared";

export function RequestFacts({ details }: { details: RequestDetails }) {
  const rows: [string, string | null][] = [
    ["Gear held", formatRange(details.hold)],
    ["Where", details.destination],
    ["Height", formatHeight(details.heightCm)],
    ["Weight", formatWeight(details.weightKg)],
    ["Gender", GENDER_LABEL[details.gender]],
    ["Boot size", details.bootSize === null ? null : `Mondo ${details.bootSize}`],
    ["Experience", details.experience],
    ["Boot preference", describeBootPref(details.bootPref)],
    [details.equipment === "ski" ? "Ski preference" : "Board preference", describeSkiPref(details.skiPref)],
  ];
  return (
    <dl className="facts">
      {rows.map(([label, value]) =>
        value === null ? null : (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ),
      )}
    </dl>
  );
}

export function AssignedList({ assigned, gear }: { assigned: AssignedGear; gear: GearItem[] }) {
  const describe = (id: string) => {
    const item = gear.find((g) => g.id === id);
    return item ? `${item.model}, ${formatSize(item)}` : "";
  };
  return (
    <ul className="assigned">
      {[assigned.ski, assigned.boots].map(
        (id) =>
          id && (
            <li key={id}>
              <strong>{id}</strong> {describe(id)}
            </li>
          ),
      )}
      {assigned.skins.map((id) => (
        <li key={id}>
          <strong>{id}</strong> Skins
        </li>
      ))}
    </ul>
  );
}

export function History({ request }: { request: RequestDto }) {
  return (
    <ol className="history">
      {request.events.map((event, i) => (
        <li key={i}>
          <span className="muted">
            {new Date(event.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
          </span>{" "}
          {event.by} {event.action}
          {event.message && <blockquote>{event.message}</blockquote>}
        </li>
      ))}
    </ol>
  );
}
