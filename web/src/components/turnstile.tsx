import { useEffect, useRef } from "react";

interface TurnstileApi {
  render: (container: HTMLElement, options: Record<string, unknown>) => string | undefined;
  remove: (widget: string) => void;
}

// Cloudflare requires it to be loaded from this exact address.
const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
let loading: Promise<TurnstileApi> | null = null;

const loadOnce = () =>
  new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT;
    script.onload = () => resolve((window as unknown as { turnstile: TurnstileApi }).turnstile);
    script.onerror = () => {
      script.remove();
      reject(new Error("Turnstile didn't load"));
    };
    document.head.append(script);
  });

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Phones lose their connection now and then, so this takes a few tries. */
function load(): Promise<TurnstileApi> {
  loading ??= loadOnce()
    .catch(() => wait(1_000).then(loadOnce))
    .catch(() => wait(3_000).then(loadOnce))
    .catch((error: unknown) => {
      loading = null;
      throw error;
    });
  return loading;
}

/** Wrong settings, or a wrong clock. See https://developers.cloudflare.com/turnstile/troubleshooting/client-side-errors/error-codes/ */
const isPermanent = (code: string) => /^(110[12]|2001|4000)/.test(code);
/** Turnstile tries again by itself, and that often works. With these settings, it takes about 13 seconds to get here. */
const MAX_FAILURES = 3;
const RETRY_INTERVAL_MS = 2_000;

interface Props {
  siteKey: string;
  /** Called with null when a token expires. Cloudflare then provides another one. */
  onToken: (token: string | null) => void;
  /** Called when it looks like the check won't work, with Cloudflare's error code if there is one. It may still pass. */
  onError: (code: string | null) => void;
  /** Show the check even if it doesn't need the visitor to do anything. */
  visible: boolean;
}

/** Cloudflare's spam check. */
export function Turnstile({ siteKey, onToken, onError, visible }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const handlers = useRef({ onToken, onError });
  useEffect(() => {
    handlers.current = { onToken, onError };
  });

  useEffect(() => {
    let remove = () => {};
    let gone = false;
    let failures = 0;
    load()
      .then((turnstile) => {
        if (gone || !container.current) return;
        const widget = turnstile.render(container.current, {
          sitekey: siteKey,
          appearance: visible ? "always" : "interaction-only",
          size: "flexible",
          "retry-interval": RETRY_INTERVAL_MS,
          callback: (token: string) => {
            failures = 0;
            handlers.current.onToken(token);
          },
          "expired-callback": () => handlers.current.onToken(null),
          "error-callback": (code: string) => {
            failures++;
            if (failures >= MAX_FAILURES || isPermanent(code)) handlers.current.onError(code);
            return true;
          },
        });
        if (widget) remove = () => turnstile.remove(widget);
      })
      .catch(() => !gone && handlers.current.onError(null));
    return () => {
      gone = true;
      remove();
    };
  }, [siteKey, visible]);

  return <div ref={container} className="turnstile" />;
}
