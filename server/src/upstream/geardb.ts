import { z } from "zod";
import { AppError, RejectedError, UpstreamError } from "../errors.ts";
import { readJson, request } from "./http.ts";

/** Only the fields we rely on; anything else the gear DB sends is ignored. */
const gearType = z.object({ id: z.number(), typeName: z.string(), shorthand: z.string() });

const gear = z.object({
  id: z.string(),
  specification: z.string().nullish(),
  description: z.string().nullish(),
  size: z.string().nullish(),
  picture: z.string().nullish(),
  depositAmount: z.number().nullish(),
  broken: z.unknown(),
  missing: z.unknown(),
  retired: z.unknown(),
  checkedOutTo: z.object({ id: z.number() }).nullish(),
});

const expiry = z.object({ expires: z.string() }).nullish();
const person = z.object({
  id: z.number(),
  firstName: z.string(),
  lastName: z.string(),
  email: z.string().nullish(),
  alternateEmails: z.array(z.string()).nullish(),
  membership: expiry,
  waiver: expiry,
  frequentFlyerCheck: expiry,
});

const approval = z.object({
  id: z.number(),
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  note: z.string().nullish(),
  renter: z.object({ id: z.number(), firstName: z.string(), lastName: z.string() }),
  items: z.array(
    z.discriminatedUnion("type", [
      z.object({
        type: z.literal("specificItem"),
        item: z.object({ gearItem: z.object({ id: z.string(), type: gearType.nullish() }) }),
      }),
      z.object({ type: z.literal("gearType"), item: z.object({ quantity: z.number(), gearType }) }),
    ]),
  ),
});

/** What a search says about somebody. It leaves out alternate emails, membership and so on. */
const foundPerson = person.pick({ id: true, firstName: true, lastName: true, email: true });

const account = z.object({
  loggedIn: z.boolean(),
  user: z
    .object({
      firstName: z.string(),
      lastName: z.string(),
      groups: z.array(z.object({ id: z.number() })).nullish(),
    })
    .nullish(),
});

export type GeardbType = z.infer<typeof gearType>;
export type GeardbItem = z.infer<typeof gear> & { type: GeardbType };
export type GeardbPerson = z.infer<typeof person>;
export type FoundPerson = z.infer<typeof foundPerson>;
export type GeardbApproval = z.infer<typeof approval>;

export interface NewApproval {
  personId: number;
  startDate: string;
  endDate: string;
  note: string;
  gearIds: string[];
}

/** An approval that has to be in the gear DB, because we made it. */
export interface KnownApproval {
  approvalId: number;
  personId: number;
}

export interface ApprovalList {
  approvals: GeardbApproval[];
  /** False if the gear DB says that there are more. */
  complete: boolean;
}

/** Groups whose members may approve restricted gear, per the gear DB's own front end. */
const APPROVER_GROUPS = [24, 26];

const MAX_PAGES = 100;
const MAX_PEOPLE = 10;
/** Anybody can cause this search, and a short address is part of many others. */
const MAX_EMAIL_PAGES = 3;

const isMissing = (error: unknown) => error instanceof AppError && error.code === "geardb_missing";

/**
 * The gear DB's private JSON API: the one its own web app uses. It's
 * authenticated by a Django session, so every call acts as the person whose
 * token was provided.
 */
export class GeardbClient {
  readonly #baseUrl: string;
  readonly #token: () => string;

  constructor(baseUrl: string, token: () => string) {
    this.#baseUrl = baseUrl;
    this.#token = token;
  }

  async #call(method: string, path: string, options: { token?: string; body?: unknown } = {}): Promise<unknown> {
    const headers: Record<string, string> = { Cookie: `sessionid=${options.token ?? this.#token()}` };
    let body: string | undefined;
    if (method !== "GET") {
      const csrf = await this.#csrf();
      headers.Cookie += `; csrftoken=${csrf.cookie}`;
      headers["X-CSRFToken"] = csrf.token;
      headers.Referer = `${this.#baseUrl}/`;
      if (options.body !== undefined) {
        headers["Content-Type"] = "application/json";
        body = JSON.stringify(options.body);
      }
    }
    const url = `${this.#baseUrl}/api/v1${path}`;
    const response = await request({ service: "geardb", url, method, headers, ...(body !== undefined && { body }) });
    const where = `${method} ${new URL(url).pathname}`;
    if ([301, 302, 401, 403].includes(response.status)) {
      throw new UpstreamError("geardb", `${where}: ${response.status}`, true);
    }
    if (response.status === 404) throw new AppError(502, "geardb_missing", `The gear database has no ${path}.`);
    if (response.status >= 400 && response.status < 500) {
      const detail = (await response.text()).slice(0, 500);
      throw new RejectedError(`The gear database refused this (${response.status}): ${detail}`);
    }
    if (!response.ok) throw new UpstreamError("geardb", `${where}: ${response.status}`);
    return response.status === 204 || method === "DELETE" ? null : readJson("geardb", response);
  }

  async #csrf(): Promise<{ token: string; cookie: string }> {
    const response = await request({ service: "geardb", url: `${this.#baseUrl}/api/v1/auth/csrf/` });
    const cookie = /csrftoken=([^;]+)/.exec(response.headers.getSetCookie().join("\n"))?.[1];
    const body = z.object({ csrfToken: z.string() }).safeParse(await readJson("geardb", response));
    if (!cookie || !body.success) throw new UpstreamError("geardb", "No CSRF token");
    return { token: body.data.csrfToken, cookie };
  }

  /** Fetch a list page by page, up to the first item for which `stop` is true. */
  async #pages<T extends { id: string | number }>(
    path: string,
    params: Record<string, string>,
    schema: z.ZodType<T>,
    stop: (item: T) => boolean = () => false,
    maxPages = MAX_PAGES,
  ): Promise<{ count: number; items: Map<T["id"], T> }> {
    const page = z.object({ count: z.number(), results: z.array(schema) });
    const items = new Map<T["id"], T>();
    let read = 0;
    for (let n = 1; ; n++) {
      const query = new URLSearchParams({ ...params, ...(n > 1 && { page: String(n) }) });
      const result = page.safeParse(await this.#call("GET", `${path}?${query}`));
      if (!result.success) throw new UpstreamError("geardb", `${path}: ${z.prettifyError(result.error)}`);
      const { count, results } = result.data;
      for (const item of results) items.set(item.id, item);
      read += results.length;
      if (read >= count || results.length === 0 || n === maxPages || results.some(stop)) return { count, items };
    }
  }

  async #list<T extends { id: string | number }>(
    path: string,
    params: Record<string, string>,
    schema: z.ZodType<T>,
  ): Promise<T[]> {
    const { count, items } = await this.#pages(path, params, schema);
    if (items.size < count) throw new UpstreamError("geardb", `${path}: got ${items.size} of ${count} items`);
    return [...items.values()];
  }

  /** Who a token belongs to, or null if it isn't valid. */
  async whoAmI(token: string): Promise<{ name: string; canApprove: boolean } | null> {
    const { user } = account.parse(await this.#call("GET", "/auth/logged-in/", { token }));
    if (!user) return null;
    return {
      name: `${user.firstName} ${user.lastName}`,
      canApprove: (user.groups ?? []).some((g) => APPROVER_GROUPS.includes(g.id)),
    };
  }

  async gearTypes(): Promise<GeardbType[]> {
    return z.array(gearType).parse(await this.#call("GET", "/gear-types/"));
  }

  async gearOfType(type: GeardbType, { retired }: { retired: boolean }): Promise<GeardbItem[]> {
    const items = await this.#list("/gear/", { gearTypes: String(type.id), retired: String(retired) }, gear);
    return items.map((i) => ({
      ...i,
      // The type that comes with each item lacks the shorthand.
      type,
      // Pictures are shown straight from the gear DB, so relative addresses have to be made absolute.
      picture: i.picture ? new URL(i.picture, this.#baseUrl).href : null,
    }));
  }

  /**
   * Approvals that haven't ended yet.
   *
   * The gear DB sorts them by start date alone. Past the first page, some that start on the same day can come up twice
   * while others never do. `known` ones that were left out are looked up by their renter instead.
   */
  async approvals(known: readonly KnownApproval[]): Promise<ApprovalList> {
    const { count, items } = await this.#pages("/approvals/", { past: "false" }, approval);
    for (const { approvalId, personId } of known) {
      if (items.size >= count) break;
      if (items.has(approvalId)) continue;
      for (const found of await this.approvalsFor(personId)) items.set(found.id, found);
    }
    return { approvals: [...items.values()], complete: items.size >= count };
  }

  /** One person's approvals that haven't ended yet. */
  async approvalsFor(personId: number): Promise<GeardbApproval[]> {
    const path = `/people/${personId}/approvals/`;
    const { items } = await this.#pages(path, { past: "false" }, approval.omit({ renter: true }));
    const renter = items.size > 0 && (await this.person(personId));
    return renter ? [...items.values()].map((a) => ({ ...a, renter })) : [];
  }

  /** Approvals starting since a day, including ones that have ended. Only for display: a few could be missing. */
  async approvalsSince(start: string): Promise<GeardbApproval[]> {
    // These lists are split into pages at different points, so what one leaves out the other usually has.
    const filters: Record<string, string>[] = [{ past: "true" }, {}];
    const lists = filters.map((params) => this.#pages("/approvals/", params, approval, (a) => a.startDate < start));
    return [...new Map((await Promise.all(lists)).flatMap(({ items }) => [...items])).values()];
  }

  /** The search looks at names and at primary and alternate emails. */
  async searchPeople(query: string): Promise<GeardbPerson[]> {
    const { results } = z
      .object({ results: z.array(z.object({ id: z.number() })) })
      .parse(await this.#call("GET", `/people/?${new URLSearchParams({ q: query })}`));
    // Search results leave out alternate emails, membership and so on.
    const people = await Promise.all(results.slice(0, MAX_PEOPLE).map(({ id }) => this.person(id)));
    return people.filter((p) => p !== null);
  }

  /**
   * Whoever has this as their main address. Takes the same time whether or not there is anybody, so that signing in
   * doesn't reveal it.
   */
  async personByMainEmail(email: string): Promise<FoundPerson | null> {
    const matches = (p: FoundPerson) => p.email?.toLowerCase() === email.toLowerCase();
    const { items } = await this.#pages("/people/", { q: email }, foundPerson, matches, MAX_EMAIL_PAGES);
    const found = [...items.values()].filter(matches);
    if (found.length > 1) console.warn("Several people in the gear database share a main email address.");
    return found.length === 1 ? found[0]! : null;
  }

  /** Everybody with exactly this address, main or alternate. Normally that's at most one person. */
  async peopleWithEmail(email: string): Promise<GeardbPerson[]> {
    return (await this.searchPeople(email)).filter((p) =>
      [p.email, ...(p.alternateEmails ?? [])].some((e) => e?.toLowerCase() === email.toLowerCase()),
    );
  }

  async person(id: number): Promise<GeardbPerson | null> {
    try {
      return person.parse(await this.#call("GET", `/people/${id}/`));
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async createApproval({ personId, startDate, endDate, note, gearIds }: NewApproval): Promise<void> {
    await this.#call("POST", `/people/${personId}/approvals/`, {
      body: {
        note,
        startDate,
        endDate,
        items: gearIds.map((id) => ({ type: "specificItem", item: { gearItem: id } })),
      },
    });
  }

  /** Deleting something that's already gone counts as success. */
  async deleteApproval(id: number): Promise<void> {
    try {
      await this.#call("DELETE", `/approvals/${id}/`);
    } catch (error) {
      if (isMissing(error)) return;
      throw error;
    }
  }
}
