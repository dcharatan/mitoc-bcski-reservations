/**
 * A stand-in for MITOC Trips and the gear DB, for development and tests. There
 * is no test copy of the real ones, so nothing but production should ever talk
 * to them. It mimics what we know of their APIs: session cookies, CSRF checks,
 * pagination, and approvals that can be created and deleted but not edited.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";

export const FAKE_TRIPS_TOKEN = "fake-trips-session";
export const FAKE_GEARDB_TOKEN = "fake-geardb-session";
const CSRF = "fake-csrf-token";
const PAGE_SIZE = 20;

const TYPES = {
  frame: { id: 4, typeName: "Alpine Touring Skis (Frame Bindings)", shorthand: "AS", restricted: true },
  tech: { id: 87, typeName: "Alpine Touring Skis (Tech Bindings)", shorthand: "AS", restricted: true },
  splitboard: { id: 88, typeName: "Splitboard", shorthand: "AS", restricted: true },
  boots: { id: 76, typeName: "AT boots", shorthand: "AB", restricted: true },
  skins: { id: 36, typeName: "Ski Skins", shorthand: "SK", restricted: true },
  kayak: { id: 35, typeName: "Sea Kayak", shorthand: "SK", restricted: false },
  tent: { id: 50, typeName: "Tent", shorthand: "TN", restricted: false },
};
type FakeType = (typeof TYPES)[keyof typeof TYPES];

export interface FakeGear {
  id: string;
  type: FakeType;
  specification: string;
  description: string;
  size: string;
  picture: string | null;
  restricted: boolean;
  depositAmount: number;
  available: boolean;
  broken: string | null;
  missing: string | null;
  retired: string | null;
  checkedOutTo: { id: number; firstName: string; lastName: string } | null;
}

export interface FakePerson {
  id: number;
  firstName: string;
  lastName: string;
  email: string;
  alternateEmails: string[];
  membership: { expires: string } | null;
  waiver: { expires: string } | null;
  frequentFlyerCheck: { expires: string } | null;
}

type FakeItem =
  | { type: "specificItem"; item: { gearItem: FakeGear } }
  | { type: "gearType"; item: { gearType: FakeType; quantity: number } };

export interface FakeApproval {
  id: number;
  startDate: string;
  endDate: string;
  note: string;
  renter: FakePerson;
  approvedBy: { id: number; firstName: string; lastName: string };
  items: FakeItem[];
}

function picture(color: string, label: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><rect width="200" height="200" fill="${color}"/><text x="100" y="108" font-family="sans-serif" font-size="20" fill="#fff" text-anchor="middle">${label}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function gear(
  id: string,
  type: FakeType,
  specification: string,
  size: string,
  extra: Partial<FakeGear> = {},
): FakeGear {
  return {
    id,
    type,
    specification,
    description: "",
    size,
    picture: null,
    restricted: type.restricted,
    depositAmount: { AS: 600, AB: 350, SK: 120 }[type.shorthand] ?? 0,
    available: true,
    broken: null,
    missing: null,
    retired: null,
    checkedOutTo: null,
    ...extra,
  };
}

export class FakeUpstream {
  gear: FakeGear[] = [];
  people: FakePerson[] = [];
  participants: { id: number; name: string; email: string; avatar: string }[] = [];
  approvals: FakeApproval[] = [];
  /** Simulated trouble. */
  expired = { trips: false, geardb: false };
  down = false;
  failDeletes = false;
  /** Accept an approval but never answer, like a timeout would look to us. */
  dropApprovalResponse = false;
  readonly log: string[] = [];
  readonly server: Server;
  #nextApproval = 100;

  constructor(today: string) {
    this.server = createServer((req, res) => {
      this.#handle(req, res, today).catch((error: unknown) => {
        console.error(error);
        res.writeHead(500).end();
      });
    });
    this.#seed();
  }

  #seed(): void {
    const ski = (n: number, type: FakeType, model: string, length: number, color: string, extra?: Partial<FakeGear>) =>
      gear(`AS-20-${String(n).padStart(2, "0")}`, type, model, `${length} cm`, {
        picture: picture(color, model.split(" ")[0]!),
        ...extra,
      });
    const skis = [
      ski(1, TYPES.tech, "Black Diamond Helio 88", 148, "#4a5568"),
      ski(2, TYPES.tech, "Black Diamond Helio 88", 155, "#4a5568"),
      ski(3, TYPES.tech, "Voile Hyper V6", 162, "#8a5a2b"),
      ski(4, TYPES.tech, "Voile Hyper V6", 169, "#8a5a2b"),
      ski(5, TYPES.tech, "Dynafit Seven Summits", 176, "#2f6f5e"),
      ski(6, TYPES.frame, "K2 Wayback 80", 157, "#5b4b8a"),
      ski(7, TYPES.frame, "K2 Wayback 80", 165, "#5b4b8a", { picture: null }),
      ski(8, TYPES.frame, "G3 Findr 86", 173, "#7a2f3d"),
      ski(9, TYPES.frame, "G3 Findr 86", 180, "#7a2f3d", { broken: "2026-11-30" }),
      ski(10, TYPES.frame, "K2 Wayback 80", 181, "#5b4b8a", { retired: "2026-05-01" }),
      ski(11, TYPES.splitboard, "Voile Revelator", 149, "#33658a"),
      ski(12, TYPES.splitboard, "Voile Revelator", 154, "#33658a"),
      ski(13, TYPES.splitboard, "Jones Solution", 158, "#1b4332"),
    ];
    const boots = Array.from({ length: 17 }, (_, i) =>
      gear(
        `AB-21-${String(i + 1).padStart(2, "0")}`,
        TYPES.boots,
        i % 2 ? "Scarpa Maestrale" : "Scarpa Gea",
        `${22.5 + i / 2}`,
        { picture: picture("#555", "Scarpa") },
      ),
    );
    // Numbered differently from the skis on purpose. AS-20-08 has none.
    const skins = skis
      .filter((s) => s.id !== "AS-20-08")
      .map((s, i) => gear(`SK-23-${String(i + 30)}`, TYPES.skins, `For ${s.id}.`, s.size));
    this.gear = [
      ...skis,
      ...boots,
      ...skins,
      gear("SK-18-01", TYPES.skins, "For XC touring skis", "190"),
      // Copied from the real gear DB: skins that used to belong to some skis, but don't any more.
      gear("SK-19-04", TYPES.skins, "", "155", {
        description: "For use with AS-20-02 only. Currently replaced by SK-23-31.",
      }),
      gear("SK-05-01", TYPES.kayak, "Necky Looksha", "17 ft"),
      gear("TN-19-01", TYPES.tent, "MSR Elixir 2", "2p"),
    ];
    const person = (
      id: number,
      firstName: string,
      lastName: string,
      email: string,
      alternateEmails: string[] = [],
    ) => ({
      id,
      firstName,
      lastName,
      email,
      alternateEmails,
      membership: { expires: "2027-09-01" },
      waiver: { expires: "2027-09-01" },
      // Only Sam has handed these in.
      frequentFlyerCheck: id === 3 ? { expires: "2027-09-01" } : null,
    });
    this.people = [
      person(1, "Avery", "Admin", "charatan@mit.edu"),
      person(2, "Robin", "Renter", "robin@example.com"),
      person(3, "Sam", "Skier", "sam@personal.example", ["sam@example.com"]),
      // Has a trips account under another address, so their emails don't match.
      person(4, "Max", "Mismatch", "max.old@example.com"),
      person(5, "Olive", "Other", "olive@example.com"),
    ];
    this.participants = [
      ["Avery Admin", "charatan@mit.edu"],
      ["Robin Renter", "robin@example.com"],
      ["Sam Skier", "sam@example.com"],
      ["Max Mismatch", "max@example.com"],
      ["Robin Lookalike", "not-robin@example.com"],
    ].map(([name, email], i) => ({ id: i + 1, name: name!, email: email!, avatar: "" }));
    this.approve(5, ["AS-20-03", "AB-21-09"], "2027-01-07", "2027-01-12");
    this.approvals.push({
      ...this.approve(5, [], "2027-01-07", "2027-01-12"),
      items: [{ type: "gearType", item: { gearType: TYPES.splitboard, quantity: 1 } }],
    });
  }

  item(id: string): FakeGear {
    const found = this.gear.find((g) => g.id === id);
    if (!found) throw new Error(`No such fake gear: ${id}`);
    return found;
  }

  approve(renterId: number, gearIds: string[], startDate: string, endDate: string, note = ""): FakeApproval {
    const approval: FakeApproval = {
      id: this.#nextApproval++,
      startDate,
      endDate,
      note,
      renter: this.people.find((p) => p.id === renterId)!,
      approvedBy: { id: 1, firstName: "Avery", lastName: "Admin" },
      items: gearIds.map((id) => ({ type: "specificItem", item: { gearItem: this.item(id) } })),
    };
    if (gearIds.length > 0) this.approvals.push(approval);
    return approval;
  }

  async #handle(req: IncomingMessage, res: ServerResponse, today: string): Promise<void> {
    const url = new URL(req.url!, "http://fake");
    const cookies = req.headers.cookie ?? "";
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "Content-Type": "application/json", ...headers }).end(JSON.stringify(body));
    };
    this.log.push(`${req.method} ${url.pathname}`);
    if (this.down) return send(502, {});

    if (url.pathname === "/participants.json") {
      if (this.expired.trips || !cookies.includes(`sessionid=${FAKE_TRIPS_TOKEN}`)) {
        res.writeHead(302, { Location: "/accounts/login/" }).end();
        return;
      }
      const ids = url.searchParams.getAll("id").map(Number);
      if (ids.length > 0) return send(200, { participants: this.participants.filter((p) => ids.includes(p.id)) });
      const search = (url.searchParams.get("search") ?? "").toLowerCase();
      return send(200, {
        participants: this.participants
          .filter((p) => p.name.toLowerCase().includes(search) || p.email.toLowerCase().includes(search))
          .slice(0, 20),
      });
    }

    const path = url.pathname.replace(/^\/api\/v1/, "");
    const signedIn = !this.expired.geardb && cookies.includes(`sessionid=${FAKE_GEARDB_TOKEN}`);
    if (path === "/auth/csrf/") {
      return send(200, { csrfToken: CSRF }, { "Set-Cookie": `csrftoken=${CSRF}; Path=/; SameSite=Lax` });
    }
    if (path === "/auth/logged-in/") {
      return send(
        200,
        signedIn ? { loggedIn: true, user: { ...this.people[0]!, groups: [{ id: 24 }] } } : { loggedIn: false },
      );
    }
    if (path === "/gear-types/") return send(200, Object.values(TYPES));
    if (!signedIn) return send(403, { detail: "Authentication credentials were not provided." });
    if (
      req.method !== "GET" &&
      (req.headers["x-csrftoken"] !== CSRF || !cookies.includes(`csrftoken=${CSRF}`) || !req.headers.referer)
    ) {
      return send(403, { detail: "CSRF Failed" });
    }

    const page = (results: { id: unknown }[]) => {
      const n = Number(url.searchParams.get("page") ?? 1);
      if (n > 1 && (n - 1) * PAGE_SIZE >= results.length) return send(404, { detail: "Invalid page." });
      send(200, {
        count: results.length,
        pageSize: PAGE_SIZE,
        results: results.slice((n - 1) * PAGE_SIZE, n * PAGE_SIZE),
      });
    };
    if (path === "/gear/") {
      const types = url.searchParams.getAll("gearTypes").map(Number);
      const retired = url.searchParams.get("retired");
      return page(
        this.gear
          .filter(
            (g) => types.includes(g.type.id) && (retired === null || (g.retired !== null) === (retired === "true")),
          )
          // Like the real one, gear doesn't come with its type's shorthand.
          .map((g) => ({ ...g, type: { id: g.type.id, typeName: g.type.typeName, rentalAmount: 25 } })),
      );
    }
    // Like the real one, sorted by start date alone. Those that start on the same day come in no particular order, which
    // can be a different one on every page.
    const sorted = (approvals: FakeApproval[]) => {
      const flip = Number(url.searchParams.get("page") ?? 1) % 2 === 0 ? -1 : 1;
      return approvals.toSorted((a, b) => b.startDate.localeCompare(a.startDate) || flip * (a.id - b.id));
    };
    const past = url.searchParams.get("past");
    const isListed = (a: FakeApproval) => past === null || a.endDate < today === (past === "true");
    if (path === "/approvals/") {
      return page(sorted(this.approvals.filter(isListed)));
    }
    if (path === "/people/") {
      const words = (url.searchParams.get("q") ?? "").toLowerCase().split(" ");
      return page(
        this.people
          .filter((p) => {
            const haystack = [p.firstName, p.lastName, p.email, ...p.alternateEmails].join(" ").toLowerCase();
            return words.every((w) => haystack.includes(w));
          })
          // Like the real one, only /people/:id/ has everything.
          .map(({ id, firstName, lastName, email }) => ({ id, firstName, lastName, email, rentals: [] })),
      );
    }
    let match = /^\/people\/(\d+)\/$/.exec(path);
    if (match) {
      const person = this.people.find((p) => p.id === Number(match![1]));
      return person ? send(200, person) : send(404, { detail: "Not found." });
    }
    match = /^\/people\/(\d+)\/approvals\/$/.exec(path);
    if (match && req.method === "GET") {
      const theirs = this.approvals.filter((a) => a.renter.id === Number(match![1]) && isListed(a));
      // Like the real one, it doesn't repeat who the renter is.
      return page(sorted(theirs).map(({ renter: _, ...rest }) => rest));
    }
    if (match && req.method === "POST") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw) as {
        startDate: string;
        endDate: string;
        note: string;
        items: { item: { gearItem: string } }[];
      };
      this.approve(
        Number(match[1]),
        body.items.map((i) => i.item.gearItem),
        body.startDate,
        body.endDate,
        body.note,
      );
      if (this.dropApprovalResponse) return void req.socket.destroy();
      return send(201, {});
    }
    match = /^\/approvals\/(\d+)\/$/.exec(path);
    if (match && req.method === "DELETE") {
      if (this.failDeletes) return send(500, {});
      const before = this.approvals.length;
      this.approvals = this.approvals.filter((a) => a.id !== Number(match![1]));
      if (this.approvals.length === before) return send(404, { detail: "Not found." });
      res.writeHead(204).end();
      return;
    }
    send(404, { detail: "Not found." });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { today } = await import("@bcski/shared");
  const port = 4000;
  new FakeUpstream(today()).server.listen(port, "127.0.0.1", () => {
    console.log(`Fake MITOC Trips and gear DB on http://localhost:${port}`);
    console.log(`Enter these under Admin > Connections: ${FAKE_TRIPS_TOKEN} and ${FAKE_GEARDB_TOKEN}`);
  });
}
