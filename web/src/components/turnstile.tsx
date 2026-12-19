import { useEffect, useRef } from "react";

interface TurnstileApi {
  render: (container: HTMLElement, options: Record<string, unknown>) => string | undefined;
  remove: (widget: string) => void;
}

// Cloudflare requires it to be loaded from this exact address.
const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
let loading: Promise<TurnstileApi> | null = null;

function load(): Promise<TurnstileApi> {
  loading ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT;
    script.onload = () => resolve((window as unknown as { turnstile: TurnstileApi }).turnstile);
    script.onerror = () => {
      script.remove();
      loading = null;
      reject(new Error("Turnstile didn't load"));
    };
    document.head.append(script);
  });
  return loading;
}

interface Props {
  siteKey: string;
  /** Called with null when a token expires. Cloudflare then provides another one. */
  onToken: (token: string | null) => void;
  onError: () => void;
}

/** Cloudflare's spam check. It stays hidden unless it needs the visitor to do something. */
export function Turnstile({ siteKey, onToken, onError }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const handlers = useRef({ onToken, onError });
  useEffect(() => {
    handlers.current = { onToken, onError };
  });

  useEffect(() => {
    let remove = () => {};
    let gone = false;
    load()
      .then((turnstile) => {
        if (gone || !container.current) return;
        const widget = turnstile.render(container.current, {
          sitekey: siteKey,
          appearance: "interaction-only",
          size: "flexible",
          callback: (token: string) => handlers.current.onToken(token),
          "expired-callback": () => handlers.current.onToken(null),
          "error-callback": () => {
            handlers.current.onError();
            return true;
          },
        });
        if (widget) remove = () => turnstile.remove(widget);
      })
      .catch(() => !gone && handlers.current.onError());
    return () => {
      gone = true;
      remove();
    };
  }, [siteKey]);

  return <div ref={container} className="turnstile" />;
}
