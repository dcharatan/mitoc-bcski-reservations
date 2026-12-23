import type { AddressInfo } from "node:net";
import { emptyProfile, emptyTrip, type RequestInput } from "@bcski/shared";
import { createApp, type App } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { FAKE_GEARDB_TOKEN, FAKE_TRIPS_TOKEN, FakeUpstream } from "../src/dev/fakeUpstream.ts";
import type { Email } from "../src/mail/mailer.ts";
import { openDb } from "../src/node/sqlite.ts";

export const TODAY = "2026-12-19";
export const APP_URL = "http://skis.test";
export const ADMIN = "charatan@mit.edu";

export const skiRequest = (change: Partial<RequestInput> = {}): RequestInput => ({
  ...emptyTrip(),
  ...emptyProfile(),
  equipment: "ski",
  weekend: "2027-01-09",
  destination: "Mt. Cardigan",
  height: "5'10",
  weight: "160 lb",
  gender: "X",
  bootSize: "26.5",
  experience: "Two seasons",
  bootPref: "any",
  skiPref: "any",
  ...change,
});

export class Client {
  readonly #app: App;
  #cookie = "";

  constructor(app: App) {
    this.#app = app;
  }

  /** The same browser, talking to another copy of the app. */
  on(app: App): Client {
    const client = new Client(app);
    client.#cookie = this.#cookie;
    return client;
  }

  async call(method: string, url: string, payload?: object | string, headers: Record<string, string> = {}) {
    const response = await this.#app.fetch(
      new Request(APP_URL + url, {
        method,
        ...(payload && { body: typeof payload === "string" ? payload : JSON.stringify(payload) }),
        headers: {
          ...(payload && { "Content-Type": "application/json" }),
          ...(this.#cookie && { Cookie: this.#cookie }),
          ...headers,
        },
      }),
    );
    const set = /^session=([^;]*)/.exec(response.headers.getSetCookie().join("\n"));
    if (set) this.#cookie = set[0];
    const isJson = response.headers.get("Content-Type")?.includes("json");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test convenience
    const body = (isJson ? await response.json() : null) as any;
    return { status: response.status, body, headers: Object.fromEntries(response.headers) };
  }
}

export async function startApp(env: Record<string, string> = {}) {
  const upstream = new FakeUpstream(TODAY);
  await new Promise<void>((resolve) => upstream.server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(upstream.server.address() as AddressInfo).port}`;
  const outbox: Email[] = [];
  const db = openDb(":memory:");
  /** Start the app, or start it again with the same database. */
  const start = () =>
    createApp({
      db,
      clientIp: () => "192.0.2.1",
      config: loadConfig({
        NODE_ENV: "test",
        APP_URL,
        APP_SECRET: "x".repeat(32),
        ADMIN_EMAILS: `${ADMIN}, second@example.com`,
        TRIPS_URL: url,
        GEARDB_URL: url,
        ...env,
      }),
      mailer: { send: (email) => outbox.push(email) },
      today: () => TODAY,
    });
  const app = start();

  const signIn = async (email: string) => {
    const client = new Client(app);
    const before = outbox.length;
    const response = await client.call("POST", "/api/auth/link", { email, turnstile: "harness" });
    // Without trips it's a 503 for everybody, but admins get their link anyway.
    if (![204, 503].includes(response.status)) throw new Error(`Couldn't get a link: ${JSON.stringify(response.body)}`);
    const link = outbox.slice(before).find((e) => e.subject.includes("sign-in"));
    if (!link) throw new Error("No link was sent");
    const token = /\/login\/verify[^#]*#([\w-]+)/.exec(link.text)![1]!;
    const verified = await client.call("POST", "/api/auth/verify", { token });
    if (verified.status !== 204) throw new Error("Couldn't verify");
    outbox.splice(before);
    return client;
  };

  const admin = await signIn(ADMIN);
  const connect = async () => {
    await admin.call("PUT", "/api/admin/connections/trips", { token: FAKE_TRIPS_TOKEN });
    await admin.call("PUT", "/api/admin/connections/geardb", { token: FAKE_GEARDB_TOKEN });
  };
  const close = () => {
    db.close();
    upstream.server.close();
  };
  return { app, start, upstream, outbox, signIn, admin, connect, close };
}
