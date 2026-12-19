import type { AddressInfo } from "node:net";
import { emptyProfile, emptyTrip, type RequestInput } from "@bcski/shared";
import type { FastifyInstance, InjectOptions } from "fastify";
import { buildApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { FAKE_GEARDB_TOKEN, FAKE_TRIPS_TOKEN, FakeUpstream } from "../src/dev/fakeUpstream.ts";
import type { Email } from "../src/mail/mailer.ts";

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
  readonly #app: FastifyInstance;
  #cookie = "";

  constructor(app: FastifyInstance) {
    this.#app = app;
  }

  async call(method: InjectOptions["method"], url: string, payload?: object, headers: Record<string, string> = {}) {
    const response = await this.#app.inject({
      method: method!,
      url,
      ...(payload && { payload }),
      headers: { ...(this.#cookie && { cookie: this.#cookie }), ...headers },
    });
    const set = response.cookies.find((c) => c.name === "session");
    if (set) this.#cookie = `session=${set.value}`;
    const isJson = response.headers["content-type"]?.toString().includes("json");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test convenience
    return { status: response.statusCode, body: (isJson ? response.json() : null) as any, headers: response.headers };
  }
}

export async function startApp(env: Record<string, string> = {}) {
  const upstream = new FakeUpstream(TODAY);
  await new Promise<void>((resolve) => upstream.server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(upstream.server.address() as AddressInfo).port}`;
  const outbox: Email[] = [];
  const app = await buildApp({
    config: loadConfig({
      NODE_ENV: "test",
      APP_URL,
      APP_SECRET: "x".repeat(32),
      DATABASE_PATH: ":memory:",
      ADMIN_EMAILS: `${ADMIN}, second@example.com`,
      TRIPS_URL: url,
      GEARDB_URL: url,
      ...env,
    }),
    mailer: { send: (email) => outbox.push(email) },
    today: () => TODAY,
  });

  const signIn = async (email: string) => {
    const client = new Client(app);
    const before = outbox.length;
    const response = await client.call("POST", "/api/auth/link", { email, turnstile: "harness" });
    if (response.status !== 204) throw new Error(`Couldn't get a link: ${JSON.stringify(response.body)}`);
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
  const close = async () => {
    await app.close();
    upstream.server.close();
  };
  return { app, upstream, outbox, signIn, admin, connect, close };
}
