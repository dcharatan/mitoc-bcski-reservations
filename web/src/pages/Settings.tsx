import type { SettingsDto } from "@bcski/shared";
import { useMutation } from "@tanstack/react-query";
import { useUser } from "../App.tsx";
import { Check, ErrorNotice } from "../components/ui.tsx";
import { api, queryClient } from "../lib/api.ts";

export function SettingsPage() {
  const user = useUser();
  const save = useMutation({
    mutationFn: (change: Partial<SettingsDto>) => api.updateSettings(change),
    onSuccess: (me) => queryClient.setQueryData(["me"], me),
  });
  const logout = useMutation({
    mutationFn: api.logout,
    onSuccess: () => window.location.assign("/login"),
  });
  const settings = { ...user.settings, ...(save.isPending && save.variables) };

  return (
    <>
      <h1>Settings</h1>
      <h2>Email notifications</h2>
      <Check checked={settings.notifyRequests} onChange={(notifyRequests) => save.mutate({ notifyRequests })}>
        Email me when my requests are approved, denied or need more information
      </Check>
      {user.isAdmin && (
        <Check checked={settings.notifyAdmin} onChange={(notifyAdmin) => save.mutate({ notifyAdmin })}>
          Email me about everyone's new requests and lost connections (admin)
        </Check>
      )}
      <ErrorNotice error={save.error ?? logout.error} />
      <h2>Account</h2>
      <p>
        Signed in as {user.name} ({user.email}). Your name and address come from{" "}
        <a href="https://mitoc-gear.mit.edu/">MITOC's gear database</a>.
      </p>
      <button type="button" onClick={() => logout.mutate()}>
        Sign out
      </button>
    </>
  );
}
