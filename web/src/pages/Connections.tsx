import type { ConnectionDto, GearSummary, ServiceName } from "@bcski/shared";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { ErrorNotice, Field, Loading, Notice } from "../components/ui.tsx";
import { api, queryClient, useConnections, useGearReport } from "../lib/api.ts";

const SITES: Record<ServiceName, { name: string; url: string; purpose: string; needs: string }> = {
  trips: {
    name: "MITOC Trips",
    url: "https://mitoc-trips.mit.edu",
    purpose: "Checks who may sign in, and looks up their names.",
    needs: "You need to be a trip leader there.",
  },
  geardb: {
    name: "Gear database",
    url: "https://mitoc-gear.mit.edu",
    purpose: "Lists gear and records approvals. Approvals will be in the name of whoever's token this is.",
    needs: "You need to be able to approve restricted gear there.",
  },
};

export function ConnectionsPage() {
  const connections = useConnections();
  const geardbOk = connections.data?.some((c) => c.service === "geardb" && c.ok) ?? false;
  return (
    <>
      <p className="back">
        <Link to="/admin">← Requests</Link>
      </p>
      <h1>Connections</h1>
      <p>
        This site reads and writes the two MITOC sites below using an admin's session token. Tokens are stored
        encrypted, are never shown again, and stop working after about two weeks or when you sign out over there. You'll
        get an email when one needs renewing.
      </p>
      <ErrorNotice error={connections.error} />
      {connections.isPending && <Loading />}
      {connections.data?.map((c) => (
        <Connection key={c.service} connection={c} />
      ))}
      {geardbOk && <GearReport />}
    </>
  );
}

function Connection({ connection }: { connection: ConnectionDto }) {
  const site = SITES[connection.service];
  const [token, setToken] = useState("");
  const save = useMutation({
    mutationFn: () => api.saveToken(connection.service, token),
    onSuccess: async () => {
      setToken("");
      await queryClient.invalidateQueries();
    },
  });
  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <div className="card-head">
        <h2>{site.name}</h2>
        <span className={`badge ${connection.ok ? "approved" : "denied"}`}>
          {connection.ok ? "Connected" : connection.configured ? "Needs renewing" : "Not connected"}
        </span>
      </div>
      <p>{site.purpose}</p>
      {connection.error && <Notice kind="error">{connection.error}</Notice>}
      {connection.updatedAt && (
        <p className="muted">
          Token {connection.account && `for ${connection.account} `}added by {connection.updatedBy} on{" "}
          {new Date(connection.updatedAt).toLocaleDateString()}.
        </p>
      )}
      <Field name="token" label={connection.configured ? "New token" : "Token"}>
        {(props) => (
          <input
            {...props}
            type="password"
            autoComplete="off"
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        )}
      </Field>
      <details>
        <summary>Where do I find this?</summary>
        <ol>
          <li>
            Sign in to <a href={site.url}>{site.url.replace("https://", "")}</a>. {site.needs}
          </li>
          <li>Open your browser's developer tools (F12, or ⌥⌘I on a Mac).</li>
          <li>
            Go to Application › Cookies (Chrome) or Storage › Cookies (Firefox, Safari), and choose the site's address.
          </li>
          <li>
            Copy the value of <code>sessionid</code> and paste it above. Treat it like a password.
          </li>
        </ol>
      </details>
      <ErrorNotice error={save.error} />
      <div className="actions">
        <button className="primary" disabled={!token.trim() || save.isPending}>
          {save.isPending ? "Checking…" : "Check and save"}
        </button>
      </div>
    </form>
  );
}

function GearReport() {
  const report = useGearReport(true);
  if (!report.data) return report.error ? <ErrorNotice error={report.error} /> : <Loading />;
  const { skisWithoutSkins, skisWithMultipleSkins, skinsForUnknownSkis, skisWithUnusableSkins, unreadableSizes } =
    report.data;
  const describe = (g: GearSummary) => [g.id, g.model, g.size].filter(Boolean).join(" · ");
  const sections: [string, string[]][] = [
    ["Skis and splitboards without skins", skisWithoutSkins.map(describe)],
    [
      "Skis and splitboards whose skins are broken or missing",
      skisWithUnusableSkins.map((s) => `${s.ski}: ${s.skins.join(", ")}`),
    ],
    [
      "More than one pair of skins for the same skis",
      skisWithMultipleSkins.map((s) => `${s.ski}: ${s.skins.join(", ")}`),
    ],
    [
      "Skins for skis that are retired or don't exist",
      skinsForUnknownSkis.map((s) => `${s.skins} refers to ${s.refersTo.join(", ")}`),
    ],
    ["No readable length or boot size", unreadableSizes.map(describe)],
  ];
  const found = sections.filter(([, items]) => items.length > 0);
  return (
    <section>
      <h2>Gear database check</h2>
      {found.length === 0 && <p>No problems found.</p>}
      {found.map(([title, items]) => (
        <div key={title}>
          <h3>{title}</h3>
          <ul>
            {items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}
