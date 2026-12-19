import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { ErrorNotice, Field, Loading } from "../components/ui.tsx";
import { api, queryClient } from "../lib/api.ts";

const useNext = () => {
  const next = useSearchParams()[0].get("next");
  return next && /^\/(?![/\\])/.test(next) ? next : null;
};

export function LoginPage() {
  const [email, setEmail] = useState("");
  const next = useNext();
  const send = useMutation({ mutationFn: () => api.sendLink(email, next) });

  if (send.isSuccess) {
    return (
      <>
        <h1>Check your email</h1>
        <p>
          If <strong>{email.trim()}</strong> is the main address on a MITOC Trips account, a sign-in link is on its way.
        </p>
        <p className="muted">
          Nothing after a few minutes? Check your spam folder, and check which address is the main one on your{" "}
          <a href="https://mitoc-trips.mit.edu/">MITOC Trips</a> account.
        </p>
        <button type="button" onClick={() => send.reset()}>
          Use a different address
        </button>
      </>
    );
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        send.mutate();
      }}
    >
      <h1>Sign in</h1>
      <p>Reserve backcountry skis, splitboards and boots. We'll email you a link to sign in.</p>
      <Field name="email" label="Email address" hint="Use the main address on your MITOC Trips account.">
        {(props) => (
          <input
            {...props}
            type="email"
            autoComplete="email"
            required
            autoFocus
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        )}
      </Field>
      <ErrorNotice error={send.error} />
      <button className="primary" disabled={send.isPending}>
        Email me a link
      </button>
    </form>
  );
}

/**
 * The link in the email opens this page. It waits for a click because some mail
 * systems (MIT's included) open links to scan them, which would use up the link.
 */
export function VerifyPage() {
  const next = useNext();
  const navigate = useNavigate();
  const token = window.location.hash.slice(1);
  const verify = useMutation({
    mutationFn: () => api.verify(token),
    onSuccess: async () => {
      await queryClient.resetQueries();
      void navigate(next ?? "/", { replace: true });
    },
  });
  return (
    <>
      <h1>Sign in</h1>
      <ErrorNotice error={verify.error} />
      {verify.error || !token ? (
        <Link to="/login">Ask for a new link</Link>
      ) : (
        <button className="primary" autoFocus disabled={verify.isPending} onClick={() => verify.mutate()}>
          Continue
        </button>
      )}
    </>
  );
}

/** Takes effect as soon as it's opened, as the button in the emails promises, but can be undone. */
export function UnsubscribePage() {
  const token = window.location.hash.slice(1);
  const change = useMutation({ mutationFn: (on: boolean) => api.unsubscribe(token, on) });
  const { mutate } = change;
  const started = useRef(false);
  useEffect(() => {
    if (!started.current) mutate(false);
    started.current = true;
  }, [mutate]);

  if (change.error) return <ErrorNotice error={change.error} />;
  if (!change.data) return <Loading />;
  const { email, scope } = change.data;
  const what = scope === "admin" ? "emails about other people's requests" : "emails about your requests";
  const on = change.variables;
  return (
    <>
      <h1>{on ? "Notifications are on" : "Notifications are off"}</h1>
      <p>
        {email} will {on ? "get" : "no longer get"} {what}.
      </p>
      <button type="button" disabled={change.isPending} onClick={() => mutate(!on)}>
        {on ? "Turn them off" : "Turn them back on"}
      </button>
    </>
  );
}
