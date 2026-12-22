import { availability, formatRange, today, type GearItem, type RequestDto } from "@bcski/shared";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router";
import { AvailabilityNote, GearLine, matchesSearch } from "../components/gear.tsx";
import { ErrorNotice, Loading } from "../components/ui.tsx";
import { api, queryClient, useGear, useRequests } from "../lib/api.ts";

export function ModifyPage() {
  const id = Number(useParams().id);
  const gear = useGear();
  const requests = useRequests();
  if (gear.error || requests.error) return <ErrorNotice error={gear.error ?? requests.error} />;
  if (!gear.data || !requests.data) return <Loading />;
  const request = requests.data.find((r) => r.id === id);
  if (request?.status !== "approved" || !request.assigned) return <Navigate replace to="/" />;
  return <ModifyForm request={request} inventory={gear.data.items} />;
}

function ModifyForm({ request, inventory }: { request: RequestDto; inventory: GearItem[] }) {
  const navigate = useNavigate();
  const assigned = request.assigned!;
  const [ski, setSki] = useState(assigned.ski);
  const [boots, setBoots] = useState(assigned.boots);
  const changed = ski !== assigned.ski || boots !== assigned.boots;
  const save = useMutation({
    mutationFn: () => api.modifyRequest(request.id, { ski, boots }),
    onSuccess: async () => {
      await queryClient.invalidateQueries();
      void navigate("/");
    },
    // Most likely somebody else just took it: show what's really available.
    onError: () => queryClient.invalidateQueries({ queryKey: ["gear"] }),
  });
  const picker = (current: string, value: string | null, onChange: (id: string) => void, items: GearItem[]) => (
    <Picker request={request} current={current} value={value} onChange={onChange} items={items} />
  );

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <h1>Modify reservation</h1>
      <p>
        {formatRange(request.details.trip)}. Switch to anything that isn't already reserved. Skins are swapped
        automatically to match.
      </p>
      {assigned.ski && (
        <>
          <h2>Skis and splitboards</h2>
          {picker(
            assigned.ski,
            ski,
            setSki,
            inventory.filter((g) => g.kind === "ski" || g.kind === "splitboard"),
          )}
        </>
      )}
      {assigned.boots && (
        <>
          <h2>Boots</h2>
          {picker(
            assigned.boots,
            boots,
            setBoots,
            inventory.filter((g) => g.kind === "boot"),
          )}
        </>
      )}
      <ErrorNotice error={save.error} />
      <div className="actions sticky">
        <button className="primary" disabled={!changed || save.isPending}>
          {save.isPending ? "Saving…" : "Save changes"}
        </button>
        <Link className="button" to="/">
          Back
        </Link>
      </div>
    </form>
  );
}

interface PickerProps {
  request: RequestDto;
  current: string;
  value: string | null;
  onChange: (id: string) => void;
  items: GearItem[];
}

function Picker({ request, current, value, onChange, items }: PickerProps) {
  const [search, setSearch] = useState("");
  const now = today();
  return (
    <>
      <input
        type="search"
        placeholder="Search by number, model or size"
        aria-label="Search gear"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
      />
      <ul className="choices">
        {items
          .filter((item) => item.id === value || matchesSearch(item, search))
          .map((item) => {
            const state = availability(item, request.details.hold, now);
            const isCurrent = item.id === current;
            return (
              <li key={item.id}>
                <label className={isCurrent || state === "available" ? "pick" : "pick unavailable"}>
                  <input
                    type="radio"
                    name={`pick-${current}`}
                    checked={item.id === value}
                    disabled={!isCurrent && state !== "available"}
                    onChange={() => onChange(item.id)}
                  />
                  <GearLine
                    item={item}
                    photoOnly
                    note={
                      isCurrent ? (
                        <span className="availability">Your current gear</span>
                      ) : (
                        <AvailabilityNote state={state} />
                      )
                    }
                  />
                </label>
              </li>
            );
          })}
      </ul>
    </>
  );
}
