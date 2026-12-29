import {
  holdFor,
  type AdminRequestDto,
  type Affirmations,
  type CalendarDto,
  type GearItem,
  type GearListDto,
  type RequestDto,
  type ReviewDto,
} from "@bcski/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN, APP_URL, Client, skiRequest, startApp } from "./harness.ts";

type Harness = Awaited<ReturnType<typeof startApp>>;
let h: Harness;
let robin: Client;

beforeEach(async () => {
  h = await startApp();
  await h.connect();
  robin = await h.signIn("robin@example.com");
});
afterEach(() => h.close());

/** Everything ticked, for these dates. */
const agreed = (input: Parameters<typeof holdFor>[0]): Affirmations => ({
  uphillOnly: true,
  reportDamage: true,
  noAvalancheTerrain: true,
  returnBy: holdFor(input)?.end ?? "",
  ownRisk: true,
});

const submit = (client: Client, change = {}, saveProfile = true, affirmations?: Partial<Affirmations>) => {
  const input = skiRequest(change);
  return client.call("POST", "/api/requests", {
    input,
    saveProfile,
    affirmations: { ...agreed(input), ...affirmations },
  });
};

const adminView = async (id: number): Promise<AdminRequestDto> =>
  (await h.admin.call("GET", "/api/admin/requests")).body.find((r: AdminRequestDto) => r.id === id);

const edit = (client: Client, id: number, change = {}) => {
  const input = skiRequest(change);
  return client.call("PUT", `/api/requests/${id}`, {
    input,
    saveProfile: false,
    reply: "",
    affirmations: agreed(input),
  });
};

const approve = (id: number, change = {}) =>
  h.admin.call("POST", `/api/admin/requests/${id}/approve`, {
    revision: 1,
    ski: "AS-20-02",
    boots: "AB-21-08",
    message: "",
    withoutSkins: false,
    personId: null,
    ...change,
  });

const mine = async (client: Client): Promise<RequestDto[]> => (await client.call("GET", "/api/requests")).body;

/** Approvals in the gear DB that came from this app, as lists of gear IDs. */
const ours = () =>
  h.upstream.approvals
    .filter((a) => a.note.startsWith("Reservation approved by"))
    .map((a) => a.items.map((i) => (i.type === "specificItem" ? i.item.gearItem.id : "?")));

describe("signing in", () => {
  it("only emails people in the gear DB, without saying so", async () => {
    const visitor = new Client(h.app);
    const before = h.outbox.length;
    expect((await visitor.call("POST", "/api/auth/link", { email: "stranger@example.com" })).status).toBe(204);
    // "robin@example.com" is a substring of this one's address, which the search also returns.
    expect((await visitor.call("POST", "/api/auth/link", { email: "robin@example.co" })).status).toBe(204);
    expect(h.outbox.length).toBe(before);
    expect((await visitor.call("POST", "/api/auth/link", { email: "ROBIN@example.com" })).status).toBe(204);
    expect(h.outbox.at(-1)).toMatchObject({ to: "robin@example.com" });
  });

  it("takes the name from the gear DB", async () => {
    expect((await robin.call("GET", "/api/me")).body).toMatchObject({ name: "Robin Renter", isAdmin: false });
  });

  describe("with a link", () => {
    let token: string;
    const open = (client = new Client(h.app)) => client.call("POST", "/api/auth/verify", { token });

    beforeEach(async () => {
      await new Client(h.app).call("POST", "/api/auth/link", { email: "robin@example.com" });
      token = /#([\w-]+)/.exec(h.outbox.at(-1)!.text)![1]!;
    });
    afterEach(() => void vi.useRealTimers());

    it("still works after a mail scanner has opened it", async () => {
      expect((await open()).status).toBe(204);
      const visitor = new Client(h.app);
      expect((await open(visitor)).status).toBe(204);
      expect((await visitor.call("GET", "/api/me")).body).toMatchObject({ email: "robin@example.com" });
    });

    it("stops working after half an hour", async () => {
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 29 * 60_000 });
      expect((await open()).status).toBe(204);
      vi.setSystemTime(Date.now() + 2 * 60_000);
      expect((await open()).body.error).toBe("bad_link");
    });

    it("stops working when they sign out, but nobody else's does", async () => {
      const sam = await h.signIn("sam@example.com");
      await sam.call("POST", "/api/auth/logout");
      const visitor = new Client(h.app);
      expect((await open(visitor)).status).toBe(204);
      await visitor.call("POST", "/api/auth/logout");
      expect((await open()).body.error).toBe("bad_link");
    });

    it("has to be a real one", async () => {
      token = "made-up";
      expect((await open()).body.error).toBe("bad_link");
    });
  });

  it("signs out", async () => {
    await robin.call("POST", "/api/auth/logout");
    expect((await robin.call("GET", "/api/me")).status).toBe(401);
  });

  it("limits how often a link can be requested", async () => {
    const statuses = [];
    for (let i = 0; i < 12; i++) {
      statuses.push((await new Client(h.app).call("POST", "/api/auth/link", { email: "sam@example.com" })).status);
    }
    expect(statuses.at(-1)).toBe(429);
    expect(h.outbox.filter((e) => e.to === "sam@example.com").length).toBeLessThanOrEqual(5);
  });

  it("only follows local paths after signing in", async () => {
    const link = async (next: string) => {
      await new Client(h.app).call("POST", "/api/auth/link", { email: "robin@example.com", next });
      return h.outbox.at(-1)!.text;
    };
    expect(await link("/admin?request=1")).toContain("next=%2Fadmin%3Frequest%3D1");
    expect(await link("//evil.example")).not.toContain("evil");
  });

  it("lets admins in without a gear DB token, but nobody else", async () => {
    await h.admin.call("DELETE", "/api/admin/connections/geardb");
    await expect(h.signIn(ADMIN)).resolves.toBeTruthy();
    const before = h.outbox.length;
    const response = await new Client(h.app).call("POST", "/api/auth/link", { email: "robin@example.com" });
    expect(response.status).toBe(503);
    expect(h.outbox.length).toBe(before);
  });

  it("doesn't reveal who the admins are when the gear DB can't be asked", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const ask = async (email: string) => {
      const { status, body } = await new Client(h.app).call("POST", "/api/auth/link", { email });
      return { status, body };
    };
    h.upstream.down = true;
    expect(await ask(ADMIN)).toEqual(await ask("stranger@example.com"));
    h.upstream.down = false;
    await h.admin.call("DELETE", "/api/admin/connections/geardb");
    const answer = await ask(ADMIN);
    expect(answer.status).toBe(503);
    expect(answer).toEqual(await ask("stranger@example.com"));
    vi.restoreAllMocks();
  });

  it("only accepts JSON, which forms on other sites can't send", async () => {
    const body = JSON.stringify({ email: "robin@example.com" });
    const asText = await new Client(h.app).call("POST", "/api/auth/link", body, { "Content-Type": "text/plain" });
    expect(asText).toMatchObject({ status: 400, body: { error: "bad_request" } });
    expect((await new Client(h.app).call("POST", "/api/auth/link", "{")).status).toBe(400);
  });

  it("rejects huge requests", async () => {
    const response = await robin.call("POST", "/api/requests", { input: "x".repeat(200_000) });
    expect(response).toMatchObject({ status: 413, body: { error: "too_large" } });
  });

  it("rejects requests from other sites", async () => {
    const response = await robin.call("POST", "/api/auth/logout", undefined, { origin: "https://evil.example" });
    expect(response.status).toBe(403);
  });
});

describe("a second address", () => {
  const SECOND = "https://ski.example.org";
  const env = { APP_URL: "https://skis.test", OTHER_URLS: `${SECOND}/` };
  let two: Harness;
  beforeEach(async () => {
    two = await startApp(env);
    await two.connect();
  });
  afterEach(() => two.close());

  const linkFrom = async (origin?: string) => {
    const headers: Record<string, string> = origin ? { Origin: origin } : {};
    const { status } = await new Client(two.app).call(
      "POST",
      "/api/auth/link",
      { email: "robin@example.com" },
      headers,
    );
    return { status, link: /https:\S+\/login\/verify/.exec(two.outbox.at(-1)?.text ?? "")?.[0] };
  };

  it("sends people back to the address they're using", async () => {
    expect(await linkFrom(SECOND)).toEqual({ status: 204, link: `${SECOND}/login/verify` });
    expect(await linkFrom("https://skis.test")).toEqual({ status: 204, link: "https://skis.test/login/verify" });
    expect(await linkFrom()).toEqual({ status: 204, link: "https://skis.test/login/verify" });
  });

  it("still turns other sites away", async () => {
    two.outbox.length = 0;
    for (const origin of ["https://www.example.org", "http://ski.example.org", `${SECOND}.evil.example`, "null"]) {
      expect((await linkFrom(origin)).status).toBe(403);
    }
    expect(two.outbox).toEqual([]);
  });

  it("has to be as secure as the first", () =>
    expect(startApp({ ...env, OTHER_URLS: "http://ski.example.org" })).rejects.toThrow(/https/));
});

describe("Turnstile", () => {
  const realFetch = globalThis.fetch;
  const askCloudflare = vi.fn<(body: { secret: string; response: string }) => object>();
  let protectedApp: Harness;
  const askForLink = (turnstile?: string) =>
    new Client(protectedApp.app).call("POST", "/api/auth/link", { email: ADMIN, turnstile });

  beforeEach(async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) =>
      String(url) === "https://challenges.cloudflare.com/turnstile/v0/siteverify"
        ? Response.json(askCloudflare(JSON.parse(init!.body as string)))
        : realFetch(url, init),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    askCloudflare.mockReturnValue({ success: true, "error-codes": [] });
    protectedApp = await startApp({ TURNSTILE_SITE_KEY: "site-key", TURNSTILE_SECRET_KEY: "secret-key" });
    await protectedApp.connect();
    askCloudflare.mockClear();
    protectedApp.outbox.length = 0;
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await protectedApp.close();
  });

  it("only sends a link once Cloudflare has confirmed the token", async () => {
    expect((await askForLink("token")).status).toBe(204);
    expect(askCloudflare).toHaveBeenCalledWith({ secret: "secret-key", response: "token" });
    expect(protectedApp.outbox).toHaveLength(1);
  });

  it("refuses missing, used and made-up tokens", async () => {
    expect((await askForLink()).body.error).toBe("turnstile");
    expect(askCloudflare).not.toHaveBeenCalled();
    askCloudflare.mockReturnValue({ success: false, "error-codes": ["timeout-or-duplicate"] });
    expect((await askForLink("used")).body.error).toBe("turnstile");
    expect(protectedApp.outbox).toEqual([]);
  });

  it("doesn't blame the visitor, or let them through, when the check itself is broken", async () => {
    askCloudflare.mockReturnValue({ success: false, "error-codes": ["invalid-input-secret"] });
    expect((await askForLink("token")).body.error).toBe("turnstile_unavailable");
    askCloudflare.mockImplementation(() => {
      throw new TypeError("fetch failed");
    });
    expect((await askForLink("token")).body.error).toBe("turnstile_unavailable");
    expect(protectedApp.outbox).toEqual([]);
  });

  it("tells the page to show the widget, and lets it load, only when it's on", async () => {
    const on = await new Client(protectedApp.app).call("GET", "/api/auth/config");
    expect(on.body).toEqual({ turnstileSiteKey: "site-key" });
    expect(on.headers["content-security-policy"]).toMatch(/script-src 'self' https:\/\/challenges\.cloudflare\.com;/);
    const off = await new Client(h.app).call("GET", "/api/auth/config");
    expect(off.body).toEqual({ turnstileSiteKey: null });
    expect(off.headers["content-security-policy"]).not.toContain("cloudflare");
  });

  it("needs both keys", () =>
    expect(startApp({ TURNSTILE_SITE_KEY: "site-key" })).rejects.toThrow(/TURNSTILE_SECRET_KEY/));
});

describe("changing addresses", () => {
  const me = async (client: Client) => (await client.call("GET", "/api/me")).body;
  const person = (email: string) => h.upstream.people.find((p) => p.email === email)!;
  const linksFor = async (email: string) => {
    const before = h.outbox.length;
    expect((await new Client(h.app).call("POST", "/api/auth/link", { email })).status).toBe(204);
    return h.outbox.slice(before).map((e) => e.to);
  };

  it("only accepts the main address", async () => {
    // An alternate address of Sam's.
    expect(await linksFor("sam@personal.example")).toEqual([]);
    expect(await linksFor("sam@example.com")).toEqual(["sam@example.com"]);
  });

  it("keeps the account when their main address changes", async () => {
    await submit(robin);
    person("robin@example.com").email = "robin@new.example";
    const again = await h.signIn("robin@new.example");
    expect(await mine(again)).toHaveLength(1);
    expect(await me(robin)).toMatchObject({ email: "robin@new.example" });
  });

  describe("when an address moves to another person", () => {
    let mover: Client;
    let id: number;
    beforeEach(async () => {
      id = (await submit(robin)).body.id;
      await approve(id);
      person("robin@example.com").email = "robin@new.example";
      h.upstream.people.push({
        ...person("sam@example.com"),
        id: 99,
        firstName: "Pat",
        lastName: "Pal",
        email: "robin@example.com",
        alternateEmails: [],
      });
      mover = await h.signIn("robin@example.com");
    });

    it("leaves the reservations behind", async () => {
      expect(await me(mover)).toMatchObject({ name: "Pat Pal" });
      expect(await mine(mover)).toEqual([]);
      expect((await mover.call("POST", `/api/requests/${id}/cancel`)).status).toBe(404);
      expect(
        (await mover.call("POST", `/api/requests/${id}/modify`, { ski: "AS-20-04", boots: "AB-21-08" })).status,
      ).toBe(404);
      expect(await mine(robin)).toMatchObject([{ id, status: "approved" }]);
    });

    it("lets the new owner rent as themselves", async () => {
      const { id: next } = (await submit(mover, { weekend: "2027-01-23" })).body;
      expect((await approve(next)).status).toBe(204);
      expect(h.upstream.approvals.at(-1)!.renter.id).toBe(99);
    });

    it("sends news to the old owner's new address", async () => {
      await h.admin.call("POST", `/api/admin/requests/${id}/deny`, { revision: 1, message: "Sorry" });
      expect(h.outbox.at(-1)).toMatchObject({ to: "robin@new.example" });
    });
  });

  it("still delivers decisions when their address can't be refreshed", async () => {
    const { id } = (await submit(robin)).body;
    // Approving looks them up by ID once, and refreshing their address does so again.
    const realFetch = globalThis.fetch;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) =>
      String(url).endsWith("/people/2/") ? new Response("", { status: 500 }) : realFetch(url, init),
    );
    await h.admin.call("POST", `/api/admin/requests/${id}/deny`, { revision: 1, message: "Sorry" });
    vi.restoreAllMocks();
    expect(h.outbox.at(-1)).toMatchObject({ to: "robin@example.com", subject: expect.stringContaining("denied") });
  });

  it("only makes somebody an admin if the link went to an admin address", async () => {
    person(ADMIN).email = "avery@new.example";
    expect(await me(await h.signIn(ADMIN))).toMatchObject({ name: "Avery Admin", isAdmin: true });
    expect(await me(await h.signIn("avery@new.example"))).toMatchObject({ name: "Avery Admin", isAdmin: false });
  });

  it("doesn't make somebody an admin for having an admin's address on their record", async () => {
    person(ADMIN).email = "avery@new.example";
    person("robin@example.com").email = ADMIN;
    // Whoever has the admin's inbox signs in, which ties the address to Robin's record.
    expect(await me(await h.signIn(ADMIN))).toMatchObject({ name: "Robin Renter", isAdmin: true });
    expect((await robin.call("GET", "/api/admin/requests")).status).toBe(403);
    person(ADMIN).email = "robin@example.com";
    expect(await me(await h.signIn("robin@example.com"))).toMatchObject({ isAdmin: false });
  });
});

describe("people from when MITOC Trips was used to sign in", () => {
  const weekend = "2027-01-23";
  let id: number;
  /** Robin made a request, but had this address and was never tied to a gear DB record. */
  const before = async (email: string) => {
    id = (await submit(robin, { weekend })).body.id;
    h.db.prepare("UPDATE users SET geardb_person_id = NULL, email = ? WHERE email = 'robin@example.com'").run(email);
    h.db.prepare("DELETE FROM sessions WHERE email = 'robin@example.com'").run();
  };

  it("get their requests back by signing in with the same address", async () => {
    await before("robin@example.com");
    expect(await mine(await h.signIn("robin@example.com"))).toMatchObject([{ id }]);
  });

  it("are found by an alternate address, whether or not they've signed in again", async () => {
    await before("max.old@example.com");
    await h.app.maintain();
    expect(await mine(await h.signIn("max@example.com"))).toMatchObject([{ id }]);

    h.db
      .prepare("UPDATE users SET geardb_person_id = NULL, email = 'max.old@example.com' WHERE name = 'Max Mismatch'")
      .run();
    const max = await h.signIn("max@example.com");
    expect(await mine(max)).toEqual([]);
    await h.app.maintain();
    expect(await mine(max)).toMatchObject([{ id }]);
  });

  it("can be picked by an admin otherwise, unless that person has an account of their own", async () => {
    await before("gone@example.com");
    expect((await approve(id)).body.error).toBe("no_person");
    const review = (await h.admin.call("GET", `/api/admin/requests/${id}/review`)).body as ReviewDto;
    expect(review).toMatchObject({ person: null, candidates: [{ id: 2, name: "Robin Renter" }] });
    await h.signIn("sam@example.com");
    expect((await approve(id, { personId: 3 })).body.error).toBe("other_account");
    expect(ours()).toEqual([]);
    expect((await approve(id, { personId: 2 })).status).toBe(204);
  });
});

describe("connections", () => {
  it("rejects tokens that don't work and never returns the ones that do", async () => {
    const bad = await h.admin.call("PUT", "/api/admin/connections/geardb", { token: "wrong" });
    expect(bad).toMatchObject({ status: 400, body: { error: "bad_token" } });
    const { body } = await h.admin.call("GET", "/api/admin/connections");
    expect(body).toMatchObject([{ service: "geardb", ok: true, account: "Avery Admin" }]);
    expect(JSON.stringify(body)).not.toContain("fake-");
  });

  it("tells the admins once when a token expires", async () => {
    h.upstream.expired = true;
    await h.app.maintain();
    await h.app.maintain();
    const alerts = h.outbox.filter((e) => e.subject.includes("lost its connection"));
    expect(alerts.map((e) => e.to)).toEqual([ADMIN, "second@example.com"]);
    expect((await h.admin.call("GET", "/api/admin/connections")).body[0]).toMatchObject({ ok: false });
  });

  it("doesn't blame the token when the site is down", async () => {
    h.upstream.down = true;
    await h.app.maintain();
    expect((await h.admin.call("GET", "/api/admin/connections")).body[0]).toMatchObject({ ok: true });
  });

  it("is for admins only", async () => {
    for (const path of ["connections", "requests", "gear-report"])
      expect((await robin.call("GET", `/api/admin/${path}`)).status).toBe(403);
    expect((await robin.call("PUT", "/api/admin/connections/geardb", { token: "x" })).status).toBe(403);
  });
});

describe("gear", () => {
  it("lists usable skis, splitboards, boots and skins only", async () => {
    const { items } = (await robin.call("GET", "/api/gear")).body as GearListDto;
    const ids = items.map((i) => i.id);
    const count = (kind: string) => items.filter((i) => i.kind === kind).length;
    expect([count("ski"), count("splitboard"), count("boot"), count("skins")]).toEqual([8, 3, 17, 14]);
    expect(items).toHaveLength(8 + 3 + 17 + 14);
    expect(ids).not.toContain("AS-20-09"); // broken
    expect(ids).not.toContain("AS-20-10"); // retired
    expect(ids).not.toContain("SK-05-01"); // a sea kayak
    expect(items.find((i) => i.id === "SK-23-31")).toMatchObject({
      kind: "skins",
      model: "For AS-20-02.",
      lengthCm: 155,
    });
    expect(items.find((i) => i.id === "AS-20-12")).toMatchObject({ kind: "splitboard", lengthCm: 154 });
    expect(items.find((i) => i.id === "AB-21-09")).toMatchObject({ kind: "boot", mondo: 26.5 });
  });

  it("resolves relative picture addresses against the gear DB", async () => {
    h.upstream.item("AS-20-01").picture = "/media/skis.jpg";
    const { items } = (await robin.call("GET", "/api/gear")).body as GearListDto;
    expect(items.find((i) => i.id === "AS-20-01")!.picture).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/media\/skis\.jpg$/);
  });

  it("shows when gear is reserved, but not by whom", async () => {
    const { body } = await robin.call("GET", "/api/gear");
    const item = (body as GearListDto).items.find((i) => i.id === "AS-20-03")!;
    expect(item.reservations).toEqual([{ start: "2027-01-07", end: "2027-01-12", mine: false }]);
    expect(JSON.stringify(body)).not.toContain("Olive");
  });

  it("remembers the last known list through a restart", async () => {
    const before = (await robin.call("GET", "/api/gear")).body as GearListDto;
    h.upstream.down = true;
    expect((await robin.on(h.start()).call("GET", "/api/gear")).body).toEqual(before);
  });

  it("keeps showing the last known list when the gear DB goes down", async () => {
    await robin.call("GET", "/api/gear");
    h.upstream.down = true;
    expect((await robin.call("GET", "/api/gear")).status).toBe(200);
  });

  it("reports skis without usable skins", async () => {
    h.upstream.item("SK-23-32").broken = "2026-12-01T10:00:00-05:00";
    const { body } = await h.admin.call("GET", "/api/admin/gear-report");
    expect(body.skisWithoutSkins.map((s: { id: string }) => s.id)).toEqual(["AS-20-08"]);
    expect(body.skisWithUnusableSkins).toEqual([{ ski: "AS-20-03", skins: ["SK-23-32"] }]);
    expect(body.skisWithMultipleSkins).toEqual([]);
  });
});

describe("gear that can't go out", () => {
  const ids = (items: GearItem[]) => items.map((i) => i.id);

  it("lists broken and retired gear apart from what can be reserved", async () => {
    const { items, broken } = (await robin.call("GET", "/api/gear")).body as GearListDto;
    expect(ids(broken)).toEqual(["AS-20-09"]);
    expect(broken[0]!.condition).toBe("broken");
    const retired = (await robin.call("GET", "/api/gear/retired")).body as GearItem[];
    expect(ids(retired)).toEqual(["AS-20-10"]);
    expect(retired[0]!.condition).toBe("retired");
    expect(ids(items)).not.toContain("AS-20-09");
    expect(ids(items)).not.toContain("AS-20-10");
  });

  it("never lists missing gear", async () => {
    Object.assign(h.upstream.item("AS-20-09"), { missing: "2026-12-01" });
    expect(((await robin.call("GET", "/api/gear")).body as GearListDto).broken).toEqual([]);
  });

  it("is only for people who are signed in", async () =>
    expect((await new Client(h.app).call("GET", "/api/gear/retired")).status).toBe(401));
});

describe("the calendar", () => {
  const calendar = async () => (await h.admin.call("GET", "/api/admin/calendar")).body as CalendarDto;

  it("shows reservations made here along with manual ones", async () => {
    const { id } = (await submit(robin)).body;
    await approve(id);
    const { start, end, totals, reservations, complete } = await calendar();
    expect({ start, end, totals, complete }).toEqual({
      start: "2026-12-13",
      end: "2027-05-01",
      totals: { ski: 8, splitboard: 3, boot: 17 },
      complete: true,
    });
    expect(reservations.map((r) => [r.renter, r.requestId, r.items.map((i) => i.id ?? `any ${i.label}`)])).toEqual([
      ["Olive Other", null, ["AS-20-03", "AB-21-09"]],
      ["Olive Other", null, ["any Splitboard"]],
      ["Robin Renter", id, ["AS-20-02", "AB-21-08", "SK-23-31"]],
    ]);
  });

  it("includes approvals that ended earlier this season, but nothing from before or without ski gear", async () => {
    h.upstream.approve(3, ["AS-20-01"], "2026-12-08", "2026-12-15", "By hand");
    h.upstream.approve(3, ["AS-20-01"], "2026-12-01", "2026-12-12");
    h.upstream.approve(3, ["TN-19-01"], "2026-12-20", "2026-12-22");
    const sams = (await calendar()).reservations.filter((r) => r.renter === "Sam Skier");
    expect(sams).toMatchObject([{ start: "2026-12-08", requestId: null, note: "By hand" }]);
  });

  it("doesn't count gear twice while an approval that was replaced is waiting to be deleted", async () => {
    const { id } = (await submit(robin)).body;
    await approve(id);
    h.upstream.failDeletes = true;
    await robin.call("POST", `/api/requests/${id}/modify`, { ski: "AS-20-04", boots: "AB-21-08" });
    const robins = (await calendar()).reservations.filter((r) => r.renter === "Robin Renter");
    expect(robins.map((r) => r.items[0]!.id)).toEqual(["AS-20-04"]);
  });

  it("is only for admins", async () => expect((await robin.call("GET", "/api/admin/calendar")).status).toBe(403));
});

describe("when the gear database leaves approvals out of its list", () => {
  /**
   * It sorts them by start date, latest first, 20 to a page. These fill up most of the first page, so that the break
   * falls among the ones that start on January 7, of which there are two to begin with.
   */
  const fillFirstPage = (count: number) => {
    for (let i = 0; i < count; i++) h.upstream.approve(4, ["TN-19-01"], "2027-01-21", "2027-01-26");
  };

  it("finds its own", async () => {
    const { id } = (await submit(robin)).body;
    fillFirstPage(18);
    expect((await approve(id)).status).toBe(204);
    expect(ours()).toEqual([["AS-20-02", "AB-21-08", "SK-23-31"]]);
    const request = ((await h.admin.call("GET", "/api/admin/requests")).body as AdminRequestDto[])[0]!;
    expect(request).toMatchObject({ status: "approved", approvalMissing: false });
    const { items } = (await robin.call("GET", "/api/gear")).body as GearListDto;
    expect(items.find((i) => i.id === "AS-20-02")!.reservations).toMatchObject([{ mine: true }]);
    expect(((await h.admin.call("GET", "/api/admin/calendar")).body as CalendarDto).complete).toBe(true);
  });

  it("won't promise gear that might be taken, but still shows everything else", async () => {
    const { id } = (await submit(robin)).body;
    fillFirstPage(19);
    expect((await approve(id)).body.error).toBe("approvals_incomplete");
    expect(ours()).toEqual([]);
    expect((await robin.call("GET", "/api/gear")).status).toBe(200);
    expect(((await h.admin.call("GET", "/api/admin/calendar")).body as CalendarDto).complete).toBe(false);
  });
});

describe("making requests", () => {
  it("stores the request and emails every admin with the outstanding count", async () => {
    const { status, body } = await submit(robin);
    expect(status).toBe(201);
    expect(body).toMatchObject({ status: "requested", details: { hold: { start: "2027-01-07", end: "2027-01-12" } } });
    const emails = h.outbox.filter((e) => e.subject.startsWith("New request"));
    expect(emails.map((e) => e.to)).toEqual([ADMIN, "second@example.com"]);
    expect(emails[0]!.text).toContain("1 request is waiting for a decision");
    expect(emails[0]!.text).toContain("Mt. Cardigan");
  });

  it("doesn't take skins in place of skis or boots", async () => {
    const { status, body } = await submit(robin, { skiPref: "ranked", skiRanking: ["SK-23-31"] });
    expect(status).toBe(422);
    expect(body.fields.skiRanking).toMatch(/SK-23-31/);
    expect((await submit(robin, { bootPref: "ranked", bootRanking: ["SK-23-31"] })).body.fields).toHaveProperty(
      "bootRanking",
    );
  });

  it("applies the same rules as the form", async () => {
    const { status, body } = await submit(robin, { height: "tall", weekend: "2027-01-10", bootSize: "44" });
    expect(status).toBe(422);
    expect(Object.keys(body.fields).sort()).toEqual(["bootSize", "height", "weekend"]);
  });

  it.each<[string, Partial<Affirmations>]>([
    ["any of them is unticked", { noAvalancheTerrain: false }],
    ["the last one is unticked", { ownRisk: false }],
    ["they agreed to return the gear on another day", { returnBy: "2027-01-19" }],
    ["they agreed to return the gear before choosing dates", { returnBy: "" }],
  ])("needs the affirmations, and turns them down when %s", async (_, change) => {
    const { status, body } = await submit(robin, {}, true, change);
    expect(status).toBe(422);
    expect(body.fields).toEqual({ affirmations: "Check each box to continue." });
    expect(await mine(robin)).toEqual([]);
  });

  it("doesn't accept a request without affirmations, or keep them", async () => {
    const without = await robin.call("POST", "/api/requests", { input: skiRequest(), saveProfile: true });
    expect(without.status).toBe(400);
    expect((await submit(robin)).status).toBe(201);
    expect(JSON.stringify(await mine(robin))).not.toMatch(/ownRisk|returnBy/);
    expect(JSON.stringify((await robin.call("GET", "/api/me")).body)).not.toMatch(/ownRisk|returnBy/);
  });

  it("allows one request at a time, whoever it's for", async () => {
    const other = { forWhom: "other", renterName: "Sam" };
    expect((await submit(robin)).status).toBe(201);
    expect((await submit(robin)).body.fields).toHaveProperty("weekend");
    expect((await submit(robin, other)).body.fields).toHaveProperty("weekend");
    expect((await submit(robin, { ...other, weekend: "2027-01-16" })).status).toBe(201);
    expect((await submit(robin, { weekend: "2027-01-16" })).body.fields).toHaveProperty("weekend");
  });

  it("doesn't let simultaneous submissions slip past the limit", async () => {
    const results = await Promise.all([submit(robin), submit(robin), submit(robin)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 422, 422]);
  });

  it("saves the profile only when asked, and only your own", async () => {
    const saved = async () => (await robin.call("GET", "/api/me")).body.savedProfile;
    await submit(robin, {}, false);
    await submit(robin, { forWhom: "other", renterName: "Sam" }, true);
    expect(await saved()).toBeNull();
    await submit(robin, { weekend: "2027-01-16" }, true);
    expect(await saved()).toMatchObject({ height: "5'10", bootSize: "26.5" });
  });

  it("accepts shoe sizes, and tells the admins that it converted one", async () => {
    const { details } = (await submit(robin, { bootSize: "US M 8.5" })).body;
    expect(details).toMatchObject({ bootSize: 26.5, shoeSize: "US M 8.5" });
    expect(h.outbox.at(-1)!.text).toContain("Boot size: Mondo 26.5 (from US M 8.5)");
  });

  it("frees the dates again when cancelled", async () => {
    const { id } = (await submit(robin)).body;
    expect((await robin.call("POST", `/api/requests/${id}/cancel`)).status).toBe(204);
    expect((await submit(robin)).status).toBe(201);
  });

  it("keeps requests private", async () => {
    const { id } = (await submit(robin)).body;
    const sam = await h.signIn("sam@example.com");
    expect(await mine(sam)).toEqual([]);
    expect((await sam.call("POST", `/api/requests/${id}/cancel`)).status).toBe(404);
    expect((await sam.call("POST", `/api/requests/${id}/modify`, { ski: null, boots: null })).status).toBe(404);
  });
});

describe("deciding", () => {
  it("suggests free gear that matches, and flags what can't be checked", async () => {
    const { id } = (await submit(robin, { skiPref: "ranked", skiRanking: ["AS-20-03", "AS-20-04", "AS-20-02"] })).body;
    const review = (await h.admin.call("GET", `/api/admin/requests/${id}/review`)).body as ReviewDto;
    // AS-20-03 and AB-21-09 (26.5) are reserved by someone else that weekend.
    expect(review.suggestedSkis).toEqual(["AS-20-04", "AS-20-02"]);
    expect(review.suggestedBoots.sort()).toEqual(["AB-21-08", "AB-21-10"]);
    expect(review.person).toMatchObject({ id: 2, name: "Robin Renter", membershipExpires: "2027-09-01" });
    expect(review.skins["AS-20-08"]!.problem).toMatch(/No skins/);
    expect(review.typeApprovals).toEqual([]);
  });

  it.each([
    ["5'2", "AS-20-01", 148],
    ["5'10", "AS-20-07", 165],
    ["6'6", "AS-20-05", 176],
  ])("suggests skis that suit somebody who is %s", async (height, best, lengthCm) => {
    const { id } = (await submit(robin, { height })).body;
    const review = (await h.admin.call("GET", `/api/admin/requests/${id}/review`)).body as ReviewDto;
    expect(review.suggestedSkis[0]).toBe(best);
    const { items } = (await robin.call("GET", "/api/gear")).body as GearListDto;
    expect(items.find((i) => i.id === best)!.lengthCm).toBe(lengthCm);
  });

  it("warns about approvals by type that might take the same gear", async () => {
    const { id } = (await submit(robin, { equipment: "splitboard" })).body;
    const review = (await h.admin.call("GET", `/api/admin/requests/${id}/review`)).body as ReviewDto;
    expect(review.typeApprovals).toEqual(["1 × Splitboard for Olive Other"]);
    expect(review.suggestedSkis).toEqual(["AS-20-11", "AS-20-12", "AS-20-13"]);
  });

  it("logs an approval for specific items, including the matching skins", async () => {
    const { id } = (await submit(robin)).body;
    expect((await approve(id, { message: "Have fun!" })).status).toBe(204);

    expect(ours()).toEqual([["AS-20-02", "AB-21-08", "SK-23-31"]]);
    expect(h.upstream.approvals.at(-1)).toMatchObject({
      startDate: "2027-01-07",
      endDate: "2027-01-12",
      renter: { id: 2 },
      note: expect.stringMatching(/^Reservation approved by Avery Admin via skis\.test\. \[R\d+-[0-9a-f]{8}\]$/),
    });

    const [request] = await mine(robin);
    expect(request).toMatchObject({
      status: "approved",
      adminMessage: "Have fun!",
      assigned: { ski: "AS-20-02", boots: "AB-21-08", skins: ["SK-23-31"], deposit: 1070 },
    });
    const email = h.outbox.at(-1)!;
    expect(email).toMatchObject({ to: "robin@example.com", subject: `Request #${id}: approved` });
    expect(email.text).toContain("Have fun!");
    expect(email.text).toContain("AS-20-02 · Black Diamond Helio 88 · 155 cm");

    const { items } = (await robin.call("GET", "/api/gear")).body as GearListDto;
    expect(items.find((i) => i.id === "AS-20-02")!.reservations).toMatchObject([{ mine: true }]);
  });

  it("names the other person in the note", async () => {
    const { id } = (await submit(robin, { forWhom: "other", renterName: "Lee Friend" })).body;
    await approve(id);
    expect(h.upstream.approvals.at(-1)!.note).toContain("Gear is for Lee Friend.");
  });

  it("won't approve reserved, broken or wrong gear", async () => {
    const { id } = (await submit(robin)).body;
    for (const ski of ["AS-20-03", "AS-20-09", "AS-20-12", "AB-21-01", "AS-99-99"])
      expect(await approve(id, { ski })).toMatchObject({ status: 409, body: { error: "unavailable" } });
    expect((await approve(id, { ski: null, boots: null })).status).toBe(422);
    expect(ours()).toEqual([]);
  });

  it("never gives the same skis to two people", async () => {
    const sam = await h.signIn("sam@example.com");
    const ids = [(await submit(robin)).body.id, (await submit(sam)).body.id];
    const results = await Promise.all([approve(ids[0]), approve(ids[1], { boots: "AB-21-10" })]);
    expect(results.map((r) => r.status).sort()).toEqual([204, 409]);
    expect(ours()).toHaveLength(1);
  });

  it("needs confirmation to approve skis without skins", async () => {
    const { id } = (await submit(robin)).body;
    expect((await approve(id, { ski: "AS-20-08" })).body.error).toBe("skins");
    expect((await approve(id, { ski: "AS-20-08", withoutSkins: true })).status).toBe(204);
    expect(ours()).toEqual([["AS-20-08", "AB-21-08"]]);
  });

  it("stays undecided when the gear DB fails", async () => {
    const { id } = (await submit(robin)).body;
    h.upstream.expired = true;
    expect((await approve(id)).status).toBe(503);
    expect((await mine(robin))[0]).toMatchObject({ status: "requested" });
  });

  it("recognizes an approval that went through even though the answer was lost", async () => {
    const { id } = (await submit(robin)).body;
    h.upstream.dropApprovalResponse = true;
    expect((await approve(id)).status).toBe(204);
    expect(ours()).toHaveLength(1);
  });

  it("denies with a message", async () => {
    const { id } = (await submit(robin)).body;
    await h.admin.call("POST", `/api/admin/requests/${id}/deny`, {
      revision: 1,
      message: "No avalanche terrain, sorry.",
    });
    expect((await mine(robin))[0]).toMatchObject({ status: "denied", adminMessage: "No avalanche terrain, sorry." });
    expect(h.outbox.at(-1)!.text).toContain("No avalanche terrain, sorry.");
  });

  it("asks for more information, and gets an answer", async () => {
    const { id } = (await submit(robin)).body;
    expect(
      (await h.admin.call("POST", `/api/admin/requests/${id}/request-info`, { revision: 1, message: " " })).status,
    ).toBe(400);
    await h.admin.call("POST", `/api/admin/requests/${id}/request-info`, {
      revision: 1,
      message: "Who are you going with?",
    });
    expect((await mine(robin))[0]).toMatchObject({ status: "info_required" });
    expect(h.outbox.at(-1)!.text).toContain(`${APP_URL}/requests/${id}/edit`);

    const input = skiRequest({ destination: "Mt. Moosilauke" });
    const body = { input, saveProfile: false, reply: "With Sam" };
    expect((await robin.call("PUT", `/api/requests/${id}`, body)).status).toBe(400);
    const unticked = { ...body, affirmations: { ...agreed(input), uphillOnly: false } };
    expect((await robin.call("PUT", `/api/requests/${id}`, unticked)).body.fields).toHaveProperty("affirmations");
    const ticked = { ...body, affirmations: agreed(input) };
    expect((await robin.call("PUT", `/api/requests/${id}`, ticked)).body).toMatchObject({
      status: "requested",
      details: { destination: "Mt. Moosilauke" },
    });
    expect(h.outbox.at(-1)).toMatchObject({ subject: expect.stringMatching(/^Updated request/) });
    expect(h.outbox.at(-1)!.text).toContain("With Sam");
  });

  it("revokes an approval in the gear DB too", async () => {
    const { id } = (await submit(robin)).body;
    await approve(id);
    await h.admin.call("POST", `/api/admin/requests/${id}/deny`, { revision: 1, message: "" });
    expect(ours()).toEqual([]);
    expect((await mine(robin))[0]).toMatchObject({ status: "denied", assigned: null });
  });

  it("points out approvals that were deleted in the gear DB", async () => {
    const { id } = (await submit(robin)).body;
    await approve(id);
    h.upstream.approvals = [];
    await h.admin.call("GET", `/api/admin/requests/${id}/review`); // refreshes the cache
    const [request] = (await h.admin.call("GET", "/api/admin/requests")).body as AdminRequestDto[];
    expect(request!.approvalMissing).toBe(true);
  });
});

describe("one set of gear per person", () => {
  const inGeardb = (gear: string[], start: string, end: string) => h.upstream.approve(2, gear, start, end);

  it("counts approvals made directly in the gear DB", async () => {
    const { id } = (await submit(robin)).body;
    inGeardb(["AS-20-05"], "2027-01-05", "2027-01-12");
    const { status, body } = await approve(id);
    expect(status).toBe(409);
    expect(body).toMatchObject({ error: "one_per_person", message: expect.stringContaining("AS-20-05") });
    expect(ours()).toEqual([]);
  });

  it("doesn't mind other gear, or rentals that end before the trip", async () => {
    const { id } = (await submit(robin)).body;
    inGeardb(["TN-19-01"], "2027-01-05", "2027-01-12");
    inGeardb(["AS-20-05", "AB-21-01"], "2026-12-29", "2027-01-07");
    expect((await approve(id)).status).toBe(204);
  });
});

describe("deposit checks", () => {
  const approved = async (client: Client) => {
    const { id } = (await submit(client)).body;
    await approve(id);
    return { email: h.outbox.at(-1)!, request: (await mine(client))[0]! };
  };
  const person = (id: number) => h.upstream.people.find((p) => p.id === id)!;

  it("warns renters without frequent flyer checks, on the site and in the email", async () => {
    const { email, request } = await approved(robin);
    expect(request.depositWarning).toMatch(/don't have frequent flyer checks.*bring personal checks.*\$1,070 deposit/);
    expect(email.text).toContain(request.depositWarning);
    expect(email.html).toContain("$1,070 deposit");
    expect(email.text).toContain("For: You");
  });

  it("stays quiet when their checks outlast the rental", async () => {
    const { email, request } = await approved(await h.signIn("sam@example.com"));
    expect(request.depositWarning).toBeNull();
    expect(email.text).not.toContain("deposit");
  });

  it.each(["2026-12-31", "2027-01-08", "2027-01-12"])("warns when the checks expire on %s", async (expires) => {
    person(2).frequentFlyerCheck = { expires };
    expect((await approved(robin)).email.text).toContain("which doesn't cover this whole rental");
  });

  it("goes by the requester's checks when the gear is for somebody else", async () => {
    const sam = await h.signIn("sam@example.com");
    const { id } = (await submit(sam, { forWhom: "other", renterName: "Robin Renter" })).body;
    await approve(id);
    expect((await mine(sam))[0]!.depositWarning).toBeNull();
  });

  it("clears up once checks are handed in, and survives the gear DB being down", async () => {
    await approved(robin);
    person(2).frequentFlyerCheck = { expires: "2027-12-01" };
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 11 * 60_000 });
    try {
      h.upstream.down = true;
      expect((await mine(robin))[0]!.depositWarning).toMatch(/don't have/);
      h.upstream.down = false;
      expect((await mine(robin))[0]!.depositWarning).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("says nothing before approval", async () => {
    await submit(robin);
    expect((await mine(robin))[0]!.depositWarning).toBeNull();
  });
});

describe("modifying an approved reservation", () => {
  let id: number;
  const modify = (ski: string | null, boots: string | null) =>
    robin.call("POST", `/api/requests/${id}/modify`, { ski, boots });

  beforeEach(async () => {
    id = (await submit(robin)).body.id;
    await approve(id);
  });

  it("swaps the gear along with its skins", async () => {
    expect((await modify("AS-20-12", "AB-21-08")).status).toBe(204);
    expect(ours()).toEqual([["AS-20-12", "AB-21-08", "SK-23-40"]]);
    expect(h.upstream.approvals.at(-1)!.note).toMatch(/^Reservation approved by Avery Admin via skis\.test\. \[R/);
    expect((await mine(robin))[0]!.assigned).toMatchObject({ ski: "AS-20-12", boots: "AB-21-08", skins: ["SK-23-40"] });
  });

  it("only allows gear that's free", async () => {
    expect((await modify("AS-20-03", "AB-21-08")).body.error).toBe("unavailable");
    expect((await modify("AS-20-02", "AB-21-09")).body.error).toBe("unavailable");
    expect(ours()).toEqual([["AS-20-02", "AB-21-08", "SK-23-31"]]);
  });

  it("can't add or drop items", async () => expect((await modify("AS-20-04", null)).status).toBe(422));

  it("stops once the gear has been picked up", async () => {
    h.upstream.item("AS-20-02").checkedOutTo = { id: 2, firstName: "Robin", lastName: "Renter" };
    expect((await modify("AS-20-04", "AB-21-08")).body.error).toBe("picked_up");
    expect((await robin.call("POST", `/api/requests/${id}/cancel`)).body.error).toBe("picked_up");
  });

  it("retries deleting the old approval later if that fails", async () => {
    h.upstream.failDeletes = true;
    expect((await modify("AS-20-04", "AB-21-08")).status).toBe(204);
    expect(ours()).toHaveLength(2);
    h.upstream.failDeletes = false;
    await h.app.maintain();
    expect(ours()).toEqual([["AS-20-04", "AB-21-08", "SK-23-33"]]);
  });

  it("removes the approval when the reservation is cancelled", async () => {
    expect((await robin.call("POST", `/api/requests/${id}/cancel`)).status).toBe(204);
    expect(ours()).toEqual([]);
  });

  it("never touches anybody else's approvals", async () => {
    const others = h.upstream.approvals.filter((a) => !a.note.startsWith("Reservation approved by")).length;
    await modify("AS-20-04", "AB-21-08");
    await robin.call("POST", `/api/requests/${id}/cancel`);
    expect(h.upstream.approvals).toHaveLength(others);
  });
});

describe("edits and decisions", () => {
  const long = { period: "range", startDate: "2027-02-01", endDate: "2027-04-10" };
  let id: number;
  beforeEach(async () => {
    id = (await submit(robin)).body.id;
  });

  it("won't decide on a version that the admin hasn't seen", async () => {
    const { revision } = await adminView(id);
    expect((await edit(robin, id, long)).status).toBe(200);
    const stale = { status: 409, body: { error: "changed" } };
    const decide = (action: string) =>
      h.admin.call("POST", `/api/admin/requests/${id}/${action}`, { revision, message: "Hello" });
    expect(await approve(id, { revision })).toMatchObject(stale);
    expect(await decide("deny")).toMatchObject(stale);
    expect(await decide("request-info")).toMatchObject(stale);
    expect(ours()).toEqual([]);

    const seen = await adminView(id);
    expect(seen.status).toBe("requested");
    expect((await approve(id, { revision: seen.revision })).status).toBe(204);
  });

  it("doesn't let an edit slip in while the request is being approved", async () => {
    // Hold up the approval once it has started talking to the gear DB.
    const realFetch = globalThis.fetch;
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    let reached = () => {};
    const started = new Promise<void>((resolve) => (reached = resolve));
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (init?.method === "POST") {
        reached();
        await released;
      }
      return realFetch(url, init);
    });
    const approval = approve(id);
    await started;
    const change = edit(robin, id, long);
    await new Promise((resolve) => setTimeout(resolve, 50));
    release();
    expect((await approval).status).toBe(204);
    expect(await change).toMatchObject({ status: 409, body: { error: "not_editable" } });
    vi.restoreAllMocks();

    expect((await mine(robin))[0]!.details.hold).toEqual({ start: "2027-01-07", end: "2027-01-12" });
    expect(h.upstream.approvals.at(-1)).toMatchObject({ startDate: "2027-01-07", endDate: "2027-01-12" });
  });

  it("only shows admins what the gear DB said when it refuses something", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const realFetch = globalThis.fetch;
    const refuse = (method: string) =>
      vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async (url, init) =>
          init?.method === method ? new Response("internal detail", { status: 400 }) : realFetch(url, init),
        );
    refuse("POST");
    expect((await approve(id)).body.message).toContain("internal detail");
    vi.mocked(globalThis.fetch).mockRestore();
    expect((await approve(id)).status).toBe(204);
    refuse("DELETE");
    const { status, body } = await robin.call("POST", `/api/requests/${id}/cancel`);
    expect(status).toBe(502);
    expect(JSON.stringify(body)).not.toContain("internal detail");
    vi.restoreAllMocks();
  });
});

describe("deleting requests", () => {
  let id: number;
  const remove = (status: string, client = h.admin, revision = 1) =>
    client.call("POST", `/api/admin/requests/${id}/delete`, { revision, status });
  beforeEach(async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    id = (await submit(robin)).body.id;
  });
  afterEach(() => void vi.restoreAllMocks());

  it("removes a request and its history, without telling the renter", async () => {
    const before = h.outbox.length;
    expect((await remove("requested")).status).toBe(204);
    expect(await mine(robin)).toEqual([]);
    expect(await adminView(id)).toBeUndefined();
    expect(h.db.prepare("SELECT count(*) FROM request_events").pluck().get()).toBe(0);
    expect(h.outbox.length).toBe(before);
    expect((await remove("requested")).status).toBe(404);
    expect((await submit(robin)).status).toBe(201);
  });

  it("releases approved gear, unless it has been picked up", async () => {
    await approve(id);
    const boots = h.upstream.item("AB-21-08");
    boots.checkedOutTo = { id: 2, firstName: "Robin", lastName: "Renter" };
    expect((await remove("approved")).body.error).toBe("picked_up");
    expect(await mine(robin)).toHaveLength(1);
    boots.checkedOutTo = null;
    expect((await remove("approved")).status).toBe(204);
    expect(ours()).toEqual([]);
    expect(await mine(robin)).toEqual([]);
  });

  it("keeps the request if the gear DB can't delete the approval", async () => {
    await approve(id);
    h.upstream.failDeletes = true;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await remove("approved")).status).toBe(503);
    expect(await mine(robin)).toMatchObject([{ status: "approved" }]);
  });

  it("leaves the gear DB's record of past rentals alone", async () => {
    await approve(id);
    h.db.prepare("UPDATE requests SET hold_end = '2026-12-01' WHERE id = ?").run(id);
    expect((await remove("approved")).status).toBe(204);
    expect(ours()).toHaveLength(1);
  });

  it("is for admins, and only for what they've seen", async () => {
    expect((await remove("requested", robin)).status).toBe(403);
    await approve(id);
    expect((await remove("requested")).body.error).toBe("changed");
    expect((await remove("approved", h.admin, 2)).body.error).toBe("changed");
    expect(ours()).toHaveLength(1);
  });
});

describe("limits per user", () => {
  afterEach(() => void vi.useRealTimers());

  it("stops somebody from flooding the admins with email, but nobody else", async () => {
    const { id } = (await submit(robin)).body;
    const statuses: number[] = [];
    for (let i = 0; i < 25; i++) statuses.push((await edit(robin, id)).status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(19);
    expect(statuses.at(-1)).toBe(429);
    expect(h.outbox.filter((e) => /^(New|Updated) request/.test(e.subject) && e.to === ADMIN)).toHaveLength(20);

    // Cancelling and starting over doesn't help.
    expect((await robin.call("POST", `/api/requests/${id}/cancel`)).status).toBe(204);
    expect((await submit(robin)).status).toBe(429);
    expect((await submit(await h.signIn("sam@example.com"))).status).toBe(201);

    // Shorter windows being over, or upkeep, doesn't either. A day does.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 23 * 3_600_000 });
    await h.app.maintain();
    expect((await submit(robin)).status).toBe(429);
    vi.setSystemTime(Date.now() + 2 * 3_600_000);
    expect((await submit(robin)).status).toBe(201);
  });

  it("covers swaps and cancellations", async () => {
    const statuses = [];
    for (let i = 0; i < 11; i++) statuses.push((await robin.call("POST", "/api/requests/999/cancel")).status);
    expect(statuses).toEqual([...Array(10).fill(404), 429]);
    const swap = { ski: "AS-20-04", boots: "AB-21-08" };
    expect((await robin.call("POST", "/api/requests/999/modify", swap)).status).toBe(429);
  });
});

describe("notifications", () => {
  it("can be turned off in the settings", async () => {
    await robin.call("PATCH", "/api/me/settings", { notifyRequests: false });
    const { id } = (await submit(robin)).body;
    const before = h.outbox.length;
    await approve(id);
    expect(h.outbox.length).toBe(before);
  });

  it("can be turned off from a link in every email, and back on", async () => {
    const { id } = (await submit(robin)).body;
    await approve(id);
    for (const email of h.outbox) expect(email.text).toMatch(/Turn off .*: http/);

    const adminEmail = h.outbox.find((e) => e.subject.startsWith("New request"))!;
    const token = /\/unsubscribe#(\S+)/.exec(adminEmail.text)![1]!;
    const visitor = new Client(h.app);
    expect((await visitor.call("POST", "/api/unsubscribe", { token, on: false })).body.scope).toBe("admin");
    expect((await h.admin.call("GET", "/api/me")).body.settings).toEqual({ notifyRequests: true, notifyAdmin: false });
    await visitor.call("POST", "/api/unsubscribe", { token, on: true });
    expect((await h.admin.call("GET", "/api/me")).body.settings.notifyAdmin).toBe(true);
    expect((await visitor.call("POST", "/api/unsubscribe", { token: `${token}x`, on: false })).status).toBe(400);
  });

  it("supports one-click unsubscribe from mail clients", async () => {
    const { id } = (await submit(robin)).body;
    await approve(id);
    const url = h.outbox.at(-1)!.unsubscribeUrl.replace(APP_URL, "");
    const form = { "Content-Type": "application/x-www-form-urlencoded" };
    const response = await new Client(h.app).call("POST", url, "List-Unsubscribe=One-Click", form);
    expect(response.status).toBe(204);
    expect((await robin.call("GET", "/api/me")).body.settings.notifyRequests).toBe(false);
  });

  it("escapes what people type", async () => {
    await submit(robin, { destination: "<script>alert(1)</script>" });
    expect(h.outbox.at(-1)!.html).not.toContain("<script>");
  });
});
