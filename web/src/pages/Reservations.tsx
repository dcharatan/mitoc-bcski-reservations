import { describeItems, formatDate, formatRange, today, type GearItem, type RequestDto } from "@bcski/shared";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { AssignedList, History, RequestFacts } from "../components/request.tsx";
import { ConfirmDialog, ErrorNotice, Fact, Loading, Notice, StatusBadge } from "../components/ui.tsx";
import { api, queryClient, useGear, useRequests } from "../lib/api.ts";

export function ReservationsPage() {
  const requests = useRequests();
  const gear = useGear();
  const now = today();

  const all = requests.data ?? [];
  const isCurrent = (r: RequestDto) => r.details.hold.end >= now && r.status !== "cancelled";
  // The soonest trip first, and the most recent past one first.
  const current = all.filter(isCurrent).reverse();
  const past = all.filter((r) => !isCurrent(r));
  const card = (request: RequestDto) => (
    <RequestCard key={request.id} request={request} gear={gear.data?.items ?? []} over={!isCurrent(request)} />
  );

  return (
    <>
      <div className="title">
        <h1>Reservations</h1>
        <Link className="button primary" to="/requests/new">
          Request Reservation
        </Link>
      </div>
      <ErrorNotice error={requests.error} />
      {requests.isPending && <Loading />}
      {requests.data && current.length === 0 && <p className="muted">You have no upcoming reservations.</p>}
      {current.map(card)}
      {past.length > 0 && (
        <details className="past">
          <summary>Past and cancelled ({past.length})</summary>
          {past.map(card)}
        </details>
      )}
    </>
  );
}

function RequestCard({ request, gear, over }: { request: RequestDto; gear: GearItem[]; over: boolean }) {
  const { id, status, details, assigned, adminMessage, depositWarning } = request;
  const [confirming, setConfirming] = useState(false);
  const cancel = useMutation({
    mutationFn: () => api.cancelRequest(id),
    onSuccess: async () => {
      await queryClient.invalidateQueries();
      setConfirming(false);
    },
  });
  const isOpen = status === "requested" || status === "info_required";

  return (
    <article className="card">
      <div className="card-head">
        <h2>
          Request #{id}: {formatRange(details.trip)}
        </h2>
        <StatusBadge status={status} />
      </div>
      {adminMessage && status !== "cancelled" && <blockquote>{adminMessage}</blockquote>}
      {status === "approved" && assigned && (
        <>
          <AssignedList assigned={assigned} gear={gear} />
          {!over && (
            <p>
              {details.period === "weekend"
                ? `Pick up at Thursday or Friday office hours, from ${formatDate(details.hold.start)}. Return by ${formatDate(details.hold.end)}.`
                : `Pick up from ${formatDate(details.hold.start)}. Return by ${formatDate(details.hold.end)}.`}
            </p>
          )}
        </>
      )}
      {depositWarning && <Notice kind="warning">{depositWarning}</Notice>}
      <details>
        <summary>Details</summary>
        <RequestFacts details={details}>
          {details.renterName && (
            <Fact label="For" wide>
              {details.renterName}
            </Fact>
          )}
          {/* Once approved, the gear is listed above, and may have been swapped for another kind. */}
          {!assigned && (
            <Fact label="Renting" wide>
              {describeItems(details)}
            </Fact>
          )}
        </RequestFacts>
        <h3>History</h3>
        <History request={request} />
      </details>
      {!over && (isOpen || status === "approved") && (
        <div className="actions">
          {status === "approved" && (
            <Link className="button" to={`/requests/${id}/modify`}>
              Modify Reservation
            </Link>
          )}
          {isOpen && (
            <Link className={status === "info_required" ? "button primary" : "button"} to={`/requests/${id}/edit`}>
              {status === "info_required" ? "Respond" : "Edit"}
            </Link>
          )}
          <button type="button" onClick={() => setConfirming(true)}>
            Cancel {status === "approved" ? "reservation" : "request"}
          </button>
        </div>
      )}
      {confirming && (
        <ConfirmDialog
          title={status === "approved" ? "Cancel this reservation?" : "Cancel this request?"}
          confirmLabel={status === "approved" ? "Cancel reservation" : "Cancel request"}
          busy={cancel.isPending}
          error={cancel.error}
          onConfirm={() => cancel.mutate()}
          onClose={() => setConfirming(false)}
        >
          <p>
            {status === "approved"
              ? "The gear will be released for others to reserve. This can't be undone."
              : "You can always make a new one."}
          </p>
        </ConfirmDialog>
      )}
    </article>
  );
}
