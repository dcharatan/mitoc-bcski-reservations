import type { MeDto } from "@bcski/shared";
import { Navigate, NavLink, Outlet, Route, Routes, useLocation, useOutletContext } from "react-router";
import { ErrorNotice, Loading } from "./components/ui.tsx";
import { ApiFailure, useMe } from "./lib/api.ts";
import { AdminPage } from "./pages/Admin.tsx";
import { ConnectionsPage } from "./pages/Connections.tsx";
import { GearPage } from "./pages/Gear.tsx";
import { LoginPage, UnsubscribePage, VerifyPage } from "./pages/Login.tsx";
import { ModifyPage } from "./pages/Modify.tsx";
import { EditRequestPage, NewRequestPage } from "./pages/RequestForm.tsx";
import { ReservationsPage } from "./pages/Reservations.tsx";
import { SettingsPage } from "./pages/Settings.tsx";

/** The signed-in user. Only usable on pages inside SignedIn. */
export const useUser = () => useOutletContext<MeDto>();

function SignedIn() {
  const me = useMe();
  const location = useLocation();
  if (me.isPending) return <Loading />;
  if (me.error) {
    if (me.error instanceof ApiFailure && me.error.status === 401) {
      const here = location.pathname + location.search;
      return <Navigate replace to={here === "/" ? "/login" : `/login?next=${encodeURIComponent(here)}`} />;
    }
    return <ErrorNotice error={me.error} />;
  }
  return (
    <>
      <header>
        <nav className="tabs">
          <NavLink to="/" end>
            Reservations
          </NavLink>
          <NavLink to="/gear">Browse Gear</NavLink>
          {me.data.isAdmin && <NavLink to="/admin">Admin</NavLink>}
          <NavLink to="/settings">Settings</NavLink>
        </nav>
      </header>
      <main>
        <Outlet context={me.data} />
      </main>
    </>
  );
}

const SignedOut = () => (
  <div className="signed-out">
    <main className="narrow">
      <Outlet />
    </main>
    <footer className="muted">
      This is an experimental reservation system for the 26/27 season. Email{" "}
      <a href="mailto:charatan@mit.edu">charatan@mit.edu</a> with feedback.
    </footer>
  </div>
);

const AdminOnly = () => {
  const me = useUser();
  return me.isAdmin ? <Outlet context={me} /> : <Navigate replace to="/" />;
};

export function App() {
  return (
    <Routes>
      <Route element={<SignedOut />}>
        <Route path="login" element={<LoginPage />} />
        <Route path="login/verify" element={<VerifyPage />} />
        <Route path="unsubscribe" element={<UnsubscribePage />} />
      </Route>
      <Route element={<SignedIn />}>
        <Route index element={<ReservationsPage />} />
        <Route path="requests/new" element={<NewRequestPage />} />
        <Route path="requests/:id/edit" element={<EditRequestPage />} />
        <Route path="requests/:id/modify" element={<ModifyPage />} />
        <Route path="gear" element={<GearPage />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="admin" element={<AdminOnly />}>
          <Route index element={<AdminPage />} />
          <Route path="connections" element={<ConnectionsPage />} />
        </Route>
        <Route path="*" element={<p>There's nothing here.</p>} />
      </Route>
    </Routes>
  );
}
