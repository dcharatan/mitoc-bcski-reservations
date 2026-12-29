import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { ErrorNotice, Loading, Notice } from "../components/ui.tsx";
import { Turnstile } from "../components/turnstile.tsx";
import { api, queryClient, useAuthConfig } from "../lib/api.ts";

// Any picture added to this folder joins in. They're all 960 × 640.
const PHOTOS = Object.values(
  import.meta.glob<string>("../assets/login/*.webp", { eager: true, query: "?url", import: "default" }),
);

const Photo = ({ src }: { src: string }) => <img className="photo" src={src} width={960} height={640} alt="" />;

const useNext = () => {
  const next = useSearchParams()[0].get("next");
  return next && /^\/(?![/\\])/.test(next) ? next : null;
};

export function LoginPage() {
  const [email, setEmail] = useState("");
  const [photo] = useState(() => PHOTOS[Math.floor(Math.random() * PHOTOS.length)]!);
  const next = useNext();
  const config = useAuthConfig();
  const siteKey = config.data?.turnstileSiteKey;
  const [token, setToken] = useState<string | null>(null);
  const [checkError, setCheckError] = useState<{ code: string | null } | null>(null);
  const [checkVisible, setCheckVisible] = useState(false);
  // Every token works once, so each attempt needs a new widget.
  const [attempt, setAttempt] = useState(0);
  const waiting = !config.data || (!!siteKey && !token);
  const send = useMutation({
    mutationFn: () => api.sendLink(email, next, token),
    onSettled: () => {
      setToken(null);
      setAttempt((n) => n + 1);
    },
  });

  if (send.isSuccess) {
    return (
      <>
        <h1>Check your email</h1>
        <Photo src={photo} />
        <p>
          If <strong>{email.trim()}</strong> is your primary email in mitoc-gear, a sign-in link is on its
          way. <strong>Note that it usually takes a minute or two for this link to arrive.</strong>
        </p>
        <p className="muted">
          Nothing after a few minutes? Check your spam folder, and check which email is your primary one in{" "}
          <a href="https://mitoc-gear.mit.edu/">mitoc-gear</a>. It may differ from the one on mitoc-trips.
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
      <h1>MITOC Backcountry Ski Rentals</h1>
      <Photo src={photo} />
      <p>
        To sign in, enter your primary MITOC email. We will email a sign-in link.
      </p>
      <div className="field input-with-button">
        <input
          type="email"
          aria-label="Email address"
          placeholder="Email address"
          autoComplete="email"
          required
          autoFocus
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <button className="primary" disabled={send.isPending || waiting}>
          {waiting && !checkError && !config.error ? "One moment…" : "Sign In"}
        </button>
      </div>
      {siteKey && (
        <Turnstile
          key={attempt}
          siteKey={siteKey}
          visible={checkVisible}
          onToken={(token) => {
            setToken(token);
            setCheckError(null);
          }}
          onError={(code) => setCheckError({ code })}
        />
      )}
      {checkError && (
        <Notice kind="error">
          <p>
            The spam check {checkError.code ? `isn't passing (error ${checkError.code})` : "didn't load"}. Content
            blockers and VPNs can cause this. If trying again doesn't help, try another browser or network.
          </p>
          <button
            type="button"
            onClick={() => {
              setCheckError(null);
              setCheckVisible(true);
              setAttempt((n) => n + 1);
            }}
          >
            Try again
          </button>
        </Notice>
      )}
      <ErrorNotice error={send.error ?? config.error} />
      <p className="muted">
        This is an experimental reservation system for the 26/27 season. Email{" "}
        <a href="mailto:charatan@mit.edu">charatan@mit.edu</a> with feedback.
      </p>
    </form>
  );
}

/** The link in the email opens this page. */
export function VerifyPage() {
  const next = useNext();
  const navigate = useNavigate();
  const token = window.location.hash.slice(1);
  const { mutate, error } = useMutation({
    mutationFn: () => api.verify(token),
    onSuccess: async () => {
      await queryClient.resetQueries();
      void navigate(next ?? "/", { replace: true });
    },
  });
  const started = useRef(false);
  useEffect(() => {
    if (!started.current) mutate();
    started.current = true;
  }, [mutate]);

  if (!error) return <p className="muted">Signing in…</p>;
  return (
    <>
      <h1>Sign in</h1>
      <ErrorNotice error={error} />
      <p>
        <Link to="/login">Ask for a new link</Link>
      </p>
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
