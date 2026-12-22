import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { ErrorNotice, Field, Loading, Notice } from "../components/ui.tsx";
import { Turnstile } from "../components/turnstile.tsx";
import { api, queryClient, useAuthConfig } from "../lib/api.ts";

// Any picture added to this folder joins in. They're all 960 × 640. A text file with the same name is its caption.
const PICTURES = import.meta.glob<string>("../assets/login/*.webp", { eager: true, query: "?url", import: "default" });
const CAPTIONS = import.meta.glob<string>("../assets/login/*.txt", { eager: true, query: "?raw", import: "default" });
const PHOTOS = Object.entries(PICTURES).map(([path, src]) => ({
  src,
  caption: CAPTIONS[path.replace(/\.webp$/, ".txt")]?.trim() || null,
}));

const Photo = ({ photo }: { photo: (typeof PHOTOS)[number] }) => (
  <figure className="photo">
    <img src={photo.src} width={960} height={640} alt="" />
    {photo.caption && <figcaption>{photo.caption}</figcaption>}
  </figure>
);

const Links = () => (
  <footer className="page-links">
    <a href="https://mitoc.mit.edu/activities/skiing">MITOC Skiing</a>
    <a href="https://mitoc-gear.mit.edu/">Gear Database</a>
  </footer>
);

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
        <Photo photo={photo} />
        <p>
          If <strong>{email.trim()}</strong> is the primary email on a mitoc-trips account, a sign-in link is on its
          way. <strong>Note that it usually takes a minute or two for this link to arrive.</strong>
        </p>
        <p className="muted">
          Nothing after a few minutes? Check your spam folder, and check which email is the primary one on your{" "}
          <a href="https://mitoc-trips.mit.edu/">mitoc-trips</a> account.
        </p>
        <button type="button" onClick={() => send.reset()}>
          Use a different address
        </button>
        <Links />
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
      <Photo photo={photo} />
      <p>
        To sign in, please enter the primary email associated with your mitoc-trips account. We will email a sign-in
        link to this email.
      </p>
      <Field name="email" label="Email address">
        {(props) => (
          <div className="input-with-button">
            <input
              {...props}
              type="email"
              autoComplete="email"
              required
              autoFocus
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            <button className="primary" disabled={send.isPending || waiting}>
              {waiting && !checkError && !config.error ? "One moment…" : "Email me a link"}
            </button>
          </div>
        )}
      </Field>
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
      <Links />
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
      <Link to="/login">Ask for a new link</Link>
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
