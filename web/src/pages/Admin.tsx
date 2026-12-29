import {
  describeItems,
  formatDate,
  formatRange,
  formatSize,
  REQUEST_STATUSES,
  STATUS_LABEL,
  TEXT_MAX,
  today,
  type AdminRequestDto,
  type ApproveInput,
  type GearItem,
  type GearKind,
  type GeardbPersonDto,
  type RequestStatus,
  type ReviewDto,
} from "@bcski/shared";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { SeasonCalendar } from "../components/calendar.tsx";
import { AssignedList, History, RequestFacts } from "../components/request.tsx";
import { Check, ConfirmDialog, ErrorNotice, Field, Loading, Notice, StatusBadge } from "../components/ui.tsx";
import { api, ApiFailure, queryClient, useAllRequests, useConnections, useGear, useReview } from "../lib/api.ts";

export function AdminPage() {
  const requests = useAllRequests();
  const connections = useConnections();
  const [params, setParams] = useSearchParams();
  const linked = Number(params.get("request")) || null;
  const [open, setOpen] = useState<number | null>(linked);
  const [search, setSearch] = useState("");
  // Links in emails point at one request, whatever its status is by now.
  const [status, setStatus] = useState<RequestStatus | "all">(linked ? "all" : "requested");

  // Set to scroll to a request that was opened from the calendar.
  const [jump, setJump] = useState<number | null>(null);
  useEffect(() => {
    if (jump === null) return;
    document.getElementById(`request-${jump}`)?.scrollIntoView({ block: "start" });
    setJump(null);
  }, [jump]);

  const all = requests.data ?? [];
  const words = search.toLowerCase().split(/\s+/);
  const shown = all.filter((r) => {
    if (status !== "all" && r.status !== status) return false;
    const text = `#${r.id} ${r.requester.name} ${r.requester.email} ${r.details.renterName ?? ""}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  const count = (s: RequestStatus) => all.filter((r) => r.status === s).length;
  const broken = connections.data?.filter((c) => !c.ok) ?? [];

  const toggle = (id: number) => {
    setOpen(open === id ? null : id);
    if (linked) setParams({}, { replace: true });
  };

  return (
    <>
      <div className="title">
        <h1>
          Requests {count("requested") > 0 && <span className="badge pending">{count("requested")} pending</span>}
        </h1>
        <Link className="button" to="/admin/connections">
          Connections
        </Link>
      </div>
      {broken.length > 0 && (
        <Notice kind="error">
          The gear database isn't connected. <Link to="/admin/connections">Fix this</Link>
        </Notice>
      )}
      <SeasonCalendar
        requests={all}
        onOpenRequest={(id) => {
          setSearch("");
          setStatus("all");
          setOpen(id);
          setJump(id);
        }}
      />
      <div className="filters">
        <div className="filter-row">
          <label className="grow">
            Person or email
            <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
          <label>
            Status
            <select value={status} onChange={(e) => setStatus(e.target.value as RequestStatus | "all")}>
              {REQUEST_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s === "requested" ? "Pending" : STATUS_LABEL[s]} ({count(s)})
                </option>
              ))}
              <option value="all">All ({all.length})</option>
            </select>
          </label>
        </div>
      </div>
      <ErrorNotice error={requests.error} />
      {requests.isPending && <Loading />}
      {requests.data && shown.length === 0 && <p className="muted">No requests match.</p>}
      {shown.map((request) => (
        <article key={request.id} id={`request-${request.id}`} className="card">
          <button
            type="button"
            className="card-toggle"
            aria-expanded={open === request.id}
            onClick={() => toggle(request.id)}
          >
            <span>
              <strong>{request.requester.name}</strong>
              {request.details.renterName && ` for ${request.details.renterName}`}
              <br />
              {formatRange(request.details.trip)} · {describeItems(request.details)}
            </span>
            <StatusBadge status={request.status} />
          </button>
          {open === request.id && <RequestPanel request={request} />}
        </article>
      ))}
    </>
  );
}

function RequestPanel({ request }: { request: AdminRequestDto }) {
  const gear = useGear();
  const items = gear.data?.items ?? [];
  const undecided = request.status === "requested" || request.status === "info_required";
  return (
    <div className="panel">
      <p>
        Request #{request.id} by {request.requester.name}{" "}
        <a href={`mailto:${request.requester.email}`}>{request.requester.email}</a>
      </p>
      {request.approvalMissing && (
        <Notice kind="warning">
          This approval is no longer in the gear database. Somebody may have deleted it there. Revoke it here to let the
          renter know.
        </Notice>
      )}
      {request.assigned && <AssignedList assigned={request.assigned} gear={items} />}
      <RequestFacts details={request.details} />
      <details>
        <summary>History</summary>
        <History request={request} />
      </details>
      {(undecided || request.status === "denied") && <Decide request={request} gear={items} />}
      {request.status === "approved" && <Revoke request={request} />}
      <Delete request={request} />
    </div>
  );
}

const refresh = () => queryClient.invalidateQueries();
/** Show the new version if the renter has edited the request in the meantime. */
const refreshIfChanged = (error: Error) => {
  if (error instanceof ApiFailure && error.code === "changed") void refresh();
};

function Decide({ request, gear }: { request: AdminRequestDto; gear: GearItem[] }) {
  const { id, revision } = request;
  const review = useReview(id, revision);
  const [message, setMessage] = useState("");
  const after = { onSuccess: refresh, onError: refreshIfChanged };
  const ask = useMutation({ mutationFn: () => api.requestInfo(id, revision, message), ...after });
  const deny = useMutation({ mutationFn: () => api.deny(id, revision, message), ...after });
  // Kept here because the form below starts over when the request changes, and the error has to outlast that.
  const approve = useMutation({
    mutationFn: (choice: Choice) => api.approve(id, { ...choice, revision, message }),
    ...after,
  });
  const busy = ask.isPending || deny.isPending || approve.isPending;

  const messageField = (
    <Field name="message" label="Message to the renter" hint="Required when asking for more information.">
      {(props) => (
        <textarea
          {...props}
          rows={3}
          maxLength={TEXT_MAX}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
        />
      )}
    </Field>
  );
  const otherActions = request.status !== "denied" && (
    <>
      <button type="button" disabled={busy || !message.trim()} onClick={() => ask.mutate()}>
        Request information
      </button>
      <button type="button" className="danger" disabled={busy} onClick={() => deny.mutate()}>
        Deny
      </button>
    </>
  );
  const errors = <ErrorNotice error={approve.error ?? ask.error ?? deny.error} />;

  if (!review.data) {
    return (
      <>
        {review.error ? <ErrorNotice error={review.error} /> : <Loading />}
        {messageField}
        {errors}
        <div className="actions">{otherActions}</div>
      </>
    );
  }
  return (
    <Approve
      key={revision}
      request={request}
      gear={gear}
      review={review.data}
      busy={busy}
      approving={approve.isPending}
      onApprove={(choice) => approve.mutate(choice)}
      otherActions={otherActions}
    >
      {messageField}
      {errors}
    </Approve>
  );
}

type Choice = Omit<ApproveInput, "revision" | "message">;

interface ApproveProps {
  request: AdminRequestDto;
  gear: GearItem[];
  review: ReviewDto;
  busy: boolean;
  approving: boolean;
  onApprove: (choice: Choice) => void;
  otherActions: ReactNode;
  children: ReactNode;
}

function Approve({ request, gear, review, busy, approving, onApprove, otherActions, children }: ApproveProps) {
  const { details } = request;
  const [ski, setSki] = useState<string | null>(review.suggestedSkis[0] ?? null);
  const [boots, setBoots] = useState<string | null>(review.suggestedBoots[0] ?? null);
  const [withoutSkins, setWithoutSkins] = useState(false);
  const [personId, setPersonId] = useState<number | null>(null);

  const person = review.person ?? review.candidates.find((c) => c.id === personId) ?? null;
  const skins = ski ? review.skins[ski] : undefined;
  const ready = person && (ski || boots) && (!skins?.problem || withoutSkins);

  return (
    <section>
      <h3>Renter in the gear database</h3>
      {person ? (
        <p>
          {person.name} · <Expiry what="Membership" expires={person.membershipExpires} until={details.hold.end} /> ·{" "}
          <Expiry what="Waiver" expires={person.waiverExpires} until={details.hold.end} />
        </p>
      ) : (
        <Notice kind="warning">
          {review.personProblem}{" "}
          {review.candidates.length > 0
            ? "Choose the right person below if they're there."
            : "They need a record there (from their membership or waiver) before this can be approved."}
        </Notice>
      )}
      {!review.person && review.candidates.length > 0 && (
        <Field
          name="person"
          label="Gear database record"
          hint="Once approved, this is remembered for their next request."
        >
          {(props) => (
            <select {...props} value={personId ?? ""} onChange={(e) => setPersonId(Number(e.target.value) || null)}>
              <option value="">Choose</option>
              {review.candidates.map((c) => (
                <option key={c.id} value={c.id}>
                  {describePerson(c)}
                </option>
              ))}
            </select>
          )}
        </Field>
      )}

      <h3>Gear to approve</h3>
      {review.typeApprovals.length > 0 && (
        <Notice kind="warning">
          The gear database also has approvals by type for these dates, which don't say which item they'll use:{" "}
          {review.typeApprovals.join("; ")}.
        </Notice>
      )}
      {details.items.skis && (
        <GearSelect
          label={details.equipment === "splitboard" ? "Splitboard" : "Skis"}
          kind={details.equipment}
          gear={gear}
          suggested={review.suggestedSkis}
          free={Object.keys(review.skins)}
          value={ski}
          hint={skins && !skins.problem && `Includes skins ${skins.ids.join(", ")}.`}
          onChange={(id) => {
            setSki(id);
            setWithoutSkins(false);
          }}
        />
      )}
      {skins?.problem && (
        <Notice kind="warning">
          {skins.problem}
          <Check checked={withoutSkins} onChange={setWithoutSkins}>
            Approve without skins
          </Check>
        </Notice>
      )}
      {details.items.boots && (
        <GearSelect
          label="Boots"
          kind="boot"
          gear={gear}
          suggested={review.suggestedBoots}
          free={review.freeBoots}
          value={boots}
          onChange={setBoots}
        />
      )}
      {children}
      <div className="actions">
        <button
          type="button"
          className="primary"
          disabled={!ready || busy}
          onClick={() => onApprove({ ski, boots, withoutSkins, personId })}
        >
          {approving ? "Approving…" : "Approve"}
        </button>
        {otherActions}
      </div>
    </section>
  );
}

const describePerson = (p: GeardbPersonDto) => `${p.name} (${p.email || "no email"})`;

function Expiry({ what, expires, until }: { what: string; expires: string | null; until: string }) {
  const good = expires !== null && expires >= until;
  return (
    <span className={good ? undefined : "availability reserved"}>
      {expires ? `${what} until ${formatDate(expires)}, ${expires.slice(0, 4)}` : `No ${what.toLowerCase()} on file`}
      {expires && !good && " (ends too soon)"}
    </span>
  );
}

interface GearSelectProps {
  label: string;
  kind: GearKind;
  gear: GearItem[];
  suggested: string[];
  free: string[];
  value: string | null;
  hint?: ReactNode;
  onChange: (id: string | null) => void;
}

function GearSelect({ label, kind, gear, suggested, free, value, hint, onChange }: GearSelectProps) {
  const items = gear.filter((g) => g.kind === kind);
  const byId = new Map(items.map((g) => [g.id, g]));
  const options = (group: string, ids: string[], disabled = false) =>
    ids.length > 0 && (
      <optgroup label={group}>
        {ids.map((id) => {
          const item = byId.get(id);
          return (
            <option key={id} value={id} disabled={disabled}>
              {item ? `${id} · ${formatSize(item)} · ${item.model}` : id}
            </option>
          );
        })}
      </optgroup>
    );
  return (
    <Field
      name={kind}
      label={label}
      hint={hint || (suggested.length === 0 && "Nothing that matches the request is free.")}
    >
      {(props) => (
        <select {...props} value={value ?? ""} onChange={(e) => onChange(e.target.value || null)}>
          <option value="">None</option>
          {options("Matches the request, best first", suggested)}
          {options(
            "Also free",
            free.filter((id) => !suggested.includes(id)),
          )}
          {options(
            "Not free",
            items.map((g) => g.id).filter((id) => !free.includes(id)),
            true,
          )}
        </select>
      )}
    </Field>
  );
}

function Delete({ request }: { request: AdminRequestDto }) {
  const { id, revision, status, details, requester } = request;
  const [confirming, setConfirming] = useState(false);
  const remove = useMutation({
    mutationFn: () => api.deleteRequest(id, revision, status),
    onSuccess: refresh,
    onError: refreshIfChanged,
  });
  const releasesGear = status === "approved" && details.hold.end >= today();
  return (
    <div className="actions">
      <button type="button" className="danger" onClick={() => setConfirming(true)}>
        Delete this reservation
      </button>
      {confirming && (
        <ConfirmDialog
          title={`Delete request #${id}?`}
          confirmLabel={remove.isPending ? "Deleting…" : "Delete"}
          busy={remove.isPending}
          error={remove.error}
          onConfirm={() => remove.mutate()}
          onClose={() => {
            setConfirming(false);
            remove.reset();
          }}
        >
          <p>
            Are you sure? This removes {requester.name}'s request for {formatRange(details.trip)} and its history from
            this site. It can't be undone.
          </p>
          {releasesGear && <p>Its approval in the gear database is deleted too, which releases the gear.</p>}
          <p>The renter won't be told.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}

function Revoke({ request: { id, revision } }: { request: AdminRequestDto }) {
  const [message, setMessage] = useState("");
  const revoke = useMutation({
    mutationFn: () => api.deny(id, revision, message),
    onSuccess: refresh,
    onError: refreshIfChanged,
  });
  return (
    <details>
      <summary>Revoke approval</summary>
      <Field name="message" label="Message to the renter">
        {(props) => (
          <textarea
            {...props}
            rows={3}
            maxLength={TEXT_MAX}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
          />
        )}
      </Field>
      <ErrorNotice error={revoke.error} />
      <button type="button" className="danger" disabled={revoke.isPending} onClick={() => revoke.mutate()}>
        Revoke and release the gear
      </button>
    </details>
  );
}
