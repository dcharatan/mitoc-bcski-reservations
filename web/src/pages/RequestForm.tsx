import {
  checkAffirmations,
  checkBootSize,
  checkHeight,
  checkWeight,
  emptyProfile,
  emptyTrip,
  findConflict,
  fittingBoards,
  fittingBoots,
  fittingLengths,
  formatDate,
  formatHeight,
  formatWeekend,
  formatWeight,
  noAffirmations,
  returnByDate,
  GENDER_LABEL,
  holdFor,
  isDuringWinterSchool,
  ACTIVE_STATUSES,
  addDays,
  TEXT_MAX,
  today as currentDay,
  upcomingWeekends,
  validateRequest,
  weekendHold,
  type ActiveRequest,
  type Affirmations,
  type FieldErrors,
  type GearItem,
  type ProfileInput,
  type RequestDto,
  type RequestInput,
  type TripInput,
} from "@bcski/shared";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router";
import { useUser } from "../App.tsx";
import { GearRanker, type Recommendation } from "../components/gear.tsx";
import { Check, Choice, ErrorNotice, Field, Help, Loading, Notice } from "../components/ui.tsx";
import { api, ApiFailure, queryClient, useGear, useRequests } from "../lib/api.ts";

export function NewRequestPage() {
  return <RequestLoader />;
}

export function EditRequestPage() {
  return <RequestLoader id={Number(useParams().id)} />;
}

function RequestLoader({ id }: { id?: number }) {
  const gear = useGear();
  const requests = useRequests();
  if (gear.error || requests.error) return <ErrorNotice error={gear.error ?? requests.error} />;
  if (!gear.data || !requests.data) return <Loading />;
  const editing = requests.data.find((r) => r.id === id);
  if (id !== undefined && editing?.status !== "requested" && editing?.status !== "info_required") {
    return <Navigate replace to="/" />;
  }
  return <RequestForm inventory={gear.data.items} requests={requests.data} editing={editing} />;
}

interface FormProps {
  inventory: GearItem[];
  requests: RequestDto[];
  editing: RequestDto | undefined;
}

function RequestForm({ inventory, requests, editing }: FormProps) {
  const user = useUser();
  const navigate = useNavigate();
  const formRef = useRef<HTMLFormElement>(null);
  const today = currentDay();

  const [trip, setTripState] = useState<TripInput>(() => editing?.input ?? emptyTrip());
  // Two separate profiles, so that your own answers don't end up on somebody else's request.
  const [profiles, setProfiles] = useState(() => {
    const blank = { self: { ...emptyProfile(), ...user.savedProfile }, other: emptyProfile() };
    return editing ? { ...blank, [editing.details.forWhom]: editing.input } : blank;
  });
  const [saveProfile, setSaveProfile] = useState(true);
  // Never saved or filled in from an earlier request: they agree every time.
  const [affirmations, setAffirmations] = useState(noAffirmations);
  const [reply, setReply] = useState("");
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const [submitted, setSubmitted] = useState(0);
  const [serverErrors, setServerErrors] = useState<FieldErrors>({});

  const who = trip.forWhom === "other" ? "other" : "self";
  const profile: ProfileInput = profiles[who];
  const input: RequestInput = { ...profile, ...pickTrip(trip) };
  const setTrip = (change: Partial<TripInput>) => {
    setServerErrors({});
    setTripState((t) => ({ ...t, ...change }));
  };
  const setProfile = (change: Partial<ProfileInput>) => {
    setServerErrors({});
    setProfiles((p) => ({ ...p, [who]: { ...p[who], ...change } }));
  };
  const affirm = (change: Partial<Affirmations>) => {
    setServerErrors({});
    setAffirmations((a) => ({ ...a, ...change }));
  };

  const active = useMemo(
    () =>
      requests
        .filter((r) => ACTIVE_STATUSES.includes(r.status) && r.id !== editing?.id)
        .map((r): ActiveRequest => ({ id: r.id, hold: r.details.hold })),
    [requests, editing],
  );
  const hold = holdFor(trip);
  const result = validateRequest(input, { today, inventory, active });
  const affirmationsError = checkAffirmations(affirmations, hold);
  const clientErrors: FieldErrors = {
    ...(result.ok ? {} : result.errors),
    ...(affirmationsError && { affirmations: affirmationsError }),
  };
  const problemCount = Object.keys(clientErrors).length;
  const problems: FieldErrors = { ...clientErrors, ...serverErrors };
  const error = (field: keyof FieldErrors) =>
    submitted > 0 || touched.has(field) || serverErrors[field] ? problems[field] : undefined;
  const onBlur = (field: keyof FieldErrors) => () => setTouched((t) => new Set(t).add(field));

  const submit = useMutation({
    mutationFn: () =>
      editing
        ? api.updateRequest(editing.id, input, saveProfile, reply.trim(), affirmations)
        : api.createRequest(input, saveProfile, affirmations),
    onSuccess: async () => {
      await queryClient.invalidateQueries();
      void navigate("/");
    },
    onError: (failure) => {
      if (failure instanceof ApiFailure && failure.fields) setServerErrors(failure.fields);
      setSubmitted((n) => n + 1);
    },
  });

  // After a failed attempt, go to the first problem.
  useEffect(() => {
    if (submitted === 0) return;
    const field = formRef.current?.querySelector(".note.error")?.closest("[data-field]");
    field?.scrollIntoView({ block: "center" });
    field?.querySelector<HTMLElement>("input, select, textarea")?.focus({ preventScroll: true });
  }, [submitted]);

  const isSki = input.equipment === "ski";
  const isBoard = input.equipment === "splitboard";
  const wantsBoots = isSki && trip.wantsBoots;
  const wantsSkis = isBoard || (isSki && trip.wantsSkis);
  const boardWord = isBoard ? "Splitboard" : "Ski";
  const boardsWord = isBoard ? "splitboards" : "skis";
  const forOther = who === "other";

  const height = checkHeight(profile.height);
  const weight = checkWeight(profile.weight);
  const boot = checkBootSize(profile.bootSize);
  const their = forOther ? "their" : "your";
  const fit = height.value ? fittingLengths(height.value, input.equipment ?? "ski") : null;
  const fitText = fit && `Recommended for ${their} height: ${fit.min}–${fit.max} cm`;
  const recommendedBoards: Recommendation =
    height.value && fitText
      ? { heading: fitText, ids: fittingBoards(inventory, height.value, input.equipment ?? "ski").map((g) => g.id) }
      : { missing: `Enter ${their} height above to see which ${boardsWord} fit.` };
  const recommendedBoots = ((): Recommendation => {
    if (!boot.value) return { missing: `Enter ${their} ski boot size above to see which boots fit.` };
    const ids = fittingBoots(inventory, boot.value).map((g) => g.id);
    return { heading: `Recommended for ${their} boot size: Mondo ${boot.value}`, ids };
  })();
  const lengths = [
    ...new Set(inventory.flatMap((g) => (g.kind === input.equipment && g.lengthCm !== null ? [g.lengthCm] : []))),
  ].sort((a, b) => a - b);

  return (
    <form
      ref={formRef}
      className="request-form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (problemCount === 0) submit.mutate();
        else setSubmitted((n) => n + 1);
      }}
    >
      <h1>{editing ? `Edit request #${editing.id}` : "Request a reservation"}</h1>

      {editing?.status === "info_required" && editing.adminMessage && (
        <Notice kind="warning">
          <strong>More information needed:</strong> {editing.adminMessage}
        </Notice>
      )}

      <Choice
        name="forWhom"
        label="Who is this rental for?"
        inline
        options={[
          { value: "self", label: "Myself" },
          { value: "other", label: "Another person" },
        ]}
        value={trip.forWhom}
        onChange={(forWhom) => setTrip({ forWhom })}
        error={error("forWhom")}
      />
      {forOther && (
        <Field name="renterName" label="Their name" error={error("renterName")}>
          {(props) => (
            <input
              {...props}
              autoComplete="off"
              value={trip.renterName}
              onChange={(e) => setTrip({ renterName: e.target.value })}
              onBlur={onBlur("renterName")}
            />
          )}
        </Field>
      )}

      <h2>Trip</h2>
      <div className="pair stack">
        <Choice
          name="equipment"
          label="Rental type"
          inline
          options={[
            { value: "ski", label: "Ski" },
            { value: "splitboard", label: "Splitboard" },
          ]}
          value={input.equipment}
          onChange={(equipment) => setProfile({ equipment, skiRanking: [], lengthMin: null, lengthMax: null })}
          error={error("equipment")}
        />
        {isSki && (
          <fieldset className="field" data-field="wantsSkis">
            <legend>What are you renting?</legend>
            <div className="options inline">
              <Check checked={trip.wantsSkis} onChange={(wantsSkis) => setTrip({ wantsSkis })}>
                Skis
              </Check>
              <Check checked={trip.wantsBoots} onChange={(wants) => setTrip({ wantsBoots: wants })}>
                Boots
              </Check>
            </div>
            {error("wantsSkis") && <p className="note error">{error("wantsSkis")}</p>}
          </fieldset>
        )}
      </div>

      <Choice
        name="period"
        label="Rental period"
        inline
        options={[
          { value: "weekend", label: "Weekend (most common)" },
          { value: "range", label: "Date range" },
        ]}
        value={trip.period}
        onChange={(period) => setTrip({ period })}
      />
      {trip.period === "weekend" ? (
        <Field
          name="weekend"
          label="Which weekend do you want to rent for?"
          error={error("weekend")}
          hint={
            trip.weekend &&
            `Pick up ${formatDate(weekendHold(trip.weekend).start)} or ${formatDate(addDays(trip.weekend, -1))}. Return ${formatDate(weekendHold(trip.weekend).end)}.`
          }
        >
          {(props) => (
            <select
              {...props}
              value={trip.weekend}
              onChange={(e) => setTrip({ weekend: e.target.value })}
              onBlur={onBlur("weekend")}
            >
              <option value="">Choose a weekend</option>
              {upcomingWeekends(today).map((saturday) => {
                const taken = !!findConflict(weekendHold(saturday), active);
                return (
                  <option key={saturday} value={saturday} disabled={taken}>
                    {formatWeekend(saturday)}
                    {taken && " (already requested)"}
                  </option>
                );
              })}
            </select>
          )}
        </Field>
      ) : (
        <>
          <Notice>
            Most MITOC backcountry ski rentals are granted on a weekend-to-weekend basis. Unless you have special
            circumstances, please use the weekend rental option.
          </Notice>
          <div className="pair">
            <Field name="startDate" label="Start date" hint="The day you'd pick up" error={error("startDate")}>
              {(props) => (
                <input
                  {...props}
                  type="date"
                  min={today}
                  value={trip.startDate}
                  onChange={(e) => setTrip({ startDate: e.target.value })}
                  onBlur={onBlur("startDate")}
                />
              )}
            </Field>
            <Field name="endDate" label="End date" hint="The day you'd return" error={error("endDate")}>
              {(props) => (
                <input
                  {...props}
                  type="date"
                  min={trip.startDate || today}
                  value={trip.endDate}
                  onChange={(e) => setTrip({ endDate: e.target.value })}
                  onBlur={onBlur("endDate")}
                />
              )}
            </Field>
          </div>
        </>
      )}
      {hold && isDuringWinterSchool(hold) && (
        <Notice kind="warning">
          During Winter School, MITOC prioritizes official trips over personal rentals. Your reservation will only be
          approved if the equipment is not needed for official trips.
        </Notice>
      )}
      <Field
        name="destination"
        label="Where do you plan on using the gear?"
        prompt="Please describe your planned itinerary."
        error={error("destination")}
      >
        {(props) => (
          <textarea
            {...props}
            rows={2}
            maxLength={TEXT_MAX}
            value={trip.destination}
            onChange={(e) => setTrip({ destination: e.target.value })}
            onBlur={onBlur("destination")}
          />
        )}
      </Field>

      <h2>Profile</h2>
      {forOther && <p className="muted">These questions are about the person who will use the gear.</p>}
      <div className="pair">
        <Field
          name="height"
          label="Height"
          error={error("height")}
          hint={height.value ? `= ${formatHeight(height.value)}` : `Like 5'10", 70 in or 178 cm`}
        >
          {(props) => (
            <input
              {...props}
              autoComplete="off"
              value={profile.height}
              onChange={(e) => setProfile({ height: e.target.value })}
              onBlur={onBlur("height")}
            />
          )}
        </Field>
        <Field
          name="weight"
          label="Weight"
          error={error("weight")}
          hint={weight.value ? `= ${formatWeight(weight.value)}` : "Like 160 lb, 72 kg or 11 st 6 lb"}
        >
          {(props) => (
            <input
              {...props}
              autoComplete="off"
              value={profile.weight}
              onChange={(e) => setProfile({ weight: e.target.value })}
              onBlur={onBlur("weight")}
            />
          )}
        </Field>
      </div>
      <div className="pair stack">
        <Choice
          name="gender"
          label={
            <>
              Gender{" "}
              <Help label="Why do we ask for gender?">
                This is used to match {forOther ? "them" : "you"} to men's or women's ski equipment.
              </Help>
            </>
          }
          inline
          options={(["M", "F", "X"] as const).map((value) => ({ value, label: GENDER_LABEL[value] }))}
          value={profile.gender}
          onChange={(gender) => setProfile({ gender })}
          error={error("gender")}
        />
        {isSki && (
          <Field
            name="bootSize"
            label="Ski boot size"
            error={error("bootSize")}
            hint={
              boot.value
                ? `${boot.shoe ? "≈" : "="} Mondo ${boot.value}`
                : "Mondo, like 26.5, or a shoe size, like US M 9, US W 8.5 or EU 42"
            }
          >
            {(props) => (
              <input
                {...props}
                autoComplete="off"
                value={profile.bootSize}
                onChange={(e) => setProfile({ bootSize: e.target.value })}
                onBlur={onBlur("bootSize")}
              />
            )}
          </Field>
        )}
      </div>
      <Field
        name="experience"
        label={`${boardWord} experience`}
        prompt={`Please discuss ${their} relevant experience with backcountry skiing/riding and using the gear.`}
        error={error("experience")}
      >
        {(props) => (
          <textarea
            {...props}
            rows={4}
            maxLength={TEXT_MAX}
            value={profile.experience}
            onChange={(e) => setProfile({ experience: e.target.value })}
            onBlur={onBlur("experience")}
          />
        )}
      </Field>

      {wantsBoots && (
        <>
          <Choice
            name="bootPref"
            label="Ski boot preference"
            options={[
              { value: "any", label: `Anything in ${forOther ? "their" : "my"} size` },
              { value: "ranked", label: "Specific boots, in order of preference" },
            ]}
            value={profile.bootPref}
            onChange={(bootPref) => setProfile({ bootPref })}
            error={error("bootPref")}
          />
          {profile.bootPref === "ranked" && (
            <div className="field nested" data-field="bootRanking">
              <GearRanker
                kind="boot"
                inventory={inventory}
                ranking={profile.bootRanking}
                onChange={(bootRanking) => setProfile({ bootRanking })}
                hold={hold}
                today={today}
                recommended={recommendedBoots}
              />
              {error("bootRanking") && <p className="note error">{error("bootRanking")}</p>}
            </div>
          )}
        </>
      )}

      {wantsSkis && (
        <>
          <Choice
            name="skiPref"
            label={`${boardWord} preference`}
            options={[
              { value: "any", label: `Anything in ${forOther ? "their" : "my"} size` },
              { value: "length", label: "A range of lengths" },
              {
                value: "ranked",
                label: `Specific ${isBoard ? "splitboards" : "skis"}, in order of preference`,
              },
            ]}
            value={profile.skiPref}
            onChange={(skiPref) => setProfile({ skiPref })}
            error={error("skiPref")}
          />
          {profile.skiPref === "length" && (
            <div className="field nested" data-field="lengthMin">
              <div className="pair">
                {(["lengthMin", "lengthMax"] as const).map((key) => (
                  <label key={key}>
                    {key === "lengthMin" ? "Shortest" : "Longest"}
                    <select
                      value={profile[key] ?? ""}
                      onChange={(e) => setProfile({ [key]: e.target.value ? Number(e.target.value) : null })}
                    >
                      <option value="">Choose</option>
                      {lengths.map((cm) => (
                        <option key={cm} value={cm}>
                          {cm} cm
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
              <p className={error("lengthMin") ? "note error" : "note"}>
                {error("lengthMin") ??
                  (fitText ? `${fitText}.` : `Enter ${their} height above to see which lengths fit.`)}
              </p>
            </div>
          )}
          {profile.skiPref === "ranked" && (
            <div className="field nested" data-field="skiRanking">
              <GearRanker
                kind={input.equipment!}
                inventory={inventory}
                ranking={profile.skiRanking}
                onChange={(skiRanking) => setProfile({ skiRanking })}
                hold={hold}
                today={today}
                recommended={recommendedBoards}
              />
              {error("skiRanking") && <p className="note error">{error("skiRanking")}</p>}
            </div>
          )}
        </>
      )}

      {!forOther && (
        <Check checked={saveProfile} onChange={setSaveProfile}>
          Save this profile information for future rentals
        </Check>
      )}
      {editing && (
        <Field name="reply" label="Message to the admins (optional)">
          {(props) => (
            <textarea
              {...props}
              rows={3}
              maxLength={TEXT_MAX}
              value={reply}
              onChange={(e) => setReply(e.target.value)}
            />
          )}
        </Field>
      )}

      <h2 id="affirmations">Affirmations</h2>
      <div className="field" data-field="affirmations" role="group" aria-labelledby="affirmations">
        <div className="options">
          <Check checked={affirmations.uphillOnly} onChange={(uphillOnly) => affirm({ uphillOnly })}>
            I will only use this equipment for backcountry skiing or uphill resort laps. I will not use it for
            lift-powered skiing.
          </Check>
          <Check checked={affirmations.reportDamage} onChange={(reportDamage) => affirm({ reportDamage })}>
            I will report damage to the equipment and return ski skins 100% dry.
          </Check>
          <Check
            checked={affirmations.noAvalancheTerrain}
            onChange={(noAvalancheTerrain) => affirm({ noAvalancheTerrain })}
          >
            I will not use this equipment in avalanche terrain.
          </Check>
          <Check
            checked={affirmations.returnBy === returnByDate(hold)}
            onChange={(on) => affirm({ returnBy: on ? returnByDate(hold) : null })}
          >
            <span>
              I will return the equipment by <strong>{hold ? formatDate(hold.end) : "the end of the rental"}</strong>.
            </span>
          </Check>
          <Check checked={affirmations.ownRisk} onChange={(ownRisk) => affirm({ ownRisk })}>
            I understand that while we strive to keep all our gear in safe and working order, we cannot be responsible
            for personal rentals of our gear. We do not adjust nor fit boots and skis; these are responsibilities left
            to the user.
          </Check>
        </div>
        {error("affirmations") && <p className="note error">{error("affirmations")}</p>}
      </div>

      {submitted > 0 && problemCount > 0 && (
        <Notice kind="error">
          {problemCount === 1 ? "One answer needs attention." : `${problemCount} answers need attention.`}
        </Notice>
      )}
      <ErrorNotice error={submit.error} />
      <div className="actions">
        <button className="primary" disabled={submit.isPending}>
          {submit.isPending ? "Sending…" : editing ? "Send updated request" : "Submit request"}
        </button>
        <Link className="button" to="/">
          Cancel
        </Link>
      </div>
    </form>
  );
}

const pickTrip = (t: TripInput): TripInput => ({
  forWhom: t.forWhom,
  renterName: t.renterName,
  wantsSkis: t.wantsSkis,
  wantsBoots: t.wantsBoots,
  period: t.period,
  weekend: t.weekend,
  startDate: t.startDate,
  endDate: t.endDate,
  destination: t.destination,
});
