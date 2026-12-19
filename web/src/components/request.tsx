import {
  describeBootPref,
  describeBootSize,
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
import type { ReactNode } from "react";
import { GearLink } from "./gear.tsx";
import { Fact } from "./ui.tsx";

/** `children` are facts to show before the others. */
export function RequestFacts({ details, children }: { details: RequestDetails; children?: ReactNode }) {
  const bootSize = describeBootSize(details);
  const bootPref = describeBootPref(details.bootPref);
  const skiPref = describeSkiPref(details.skiPref);
  return (
    <dl className="facts">
      {children}
      <Fact label="Gear held" wide>
        {formatRange(details.hold)}
      </Fact>
      <Fact label="Height">{formatHeight(details.heightCm)}</Fact>
      <Fact label="Weight">{formatWeight(details.weightKg)}</Fact>
      <Fact label="Gender">{GENDER_LABEL[details.gender]}</Fact>
      {bootSize && <Fact label="Boot size">{bootSize}</Fact>}
      {bootPref && (
        <Fact label="Boot choice" wide>
          {bootPref}
        </Fact>
      )}
      {skiPref && (
        <Fact label={details.equipment === "ski" ? "Ski choice" : "Board choice"} wide>
          {skiPref}
        </Fact>
      )}
      <Fact label="Where" wide>
        {details.destination}
      </Fact>
      <Fact label="Experience" wide>
        {details.experience}
      </Fact>
    </dl>
  );
}

export function AssignedList({ assigned, gear }: { assigned: AssignedGear; gear: GearItem[] }) {
  return (
    <ul className="assigned">
      {[assigned.ski, assigned.boots].map((id) => {
        const item = gear.find((g) => g.id === id);
        return (
          id && (
            <li key={id}>
              {item ? <GearLink item={item} /> : <strong>{id}</strong>}
              {item && ` ${item.model}, ${formatSize(item)}`}
            </li>
          )
        );
      })}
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
