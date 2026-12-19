import { z } from "zod";
import { UpstreamError } from "../errors.ts";
import { readJson, request } from "./http.ts";

const participants = z.object({
  participants: z.array(z.object({ id: z.number(), name: z.string(), email: z.string() })),
});

export interface Participant {
  /** Stays the same when people change their addresses. */
  id: number;
  name: string;
  email: string;
}

/**
 * MITOC Trips (github.com/DavidCain/mitoc-trips). Looking people up needs the
 * session of somebody who is a trip leader there.
 */
export class TripsClient {
  readonly #baseUrl: string;
  readonly #token: () => string;

  constructor(baseUrl: string, token: () => string) {
    this.#baseUrl = baseUrl;
    this.#token = token;
  }

  /** The search only covers people's main addresses. */
  async findByEmail(email: string, token?: string): Promise<Participant | null> {
    // It's a substring match over names and emails, so insist on the exact address.
    const found = await this.#participants({ search: email }, token);
    return found.find((p) => p.email.toLowerCase() === email.toLowerCase()) ?? null;
  }

  async findById(id: number): Promise<Participant | null> {
    const found = await this.#participants({ id: String(id) });
    return found.find((p) => p.id === id) ?? null;
  }

  async #participants(query: Record<string, string>, token = this.#token()): Promise<Participant[]> {
    const response = await request({
      service: "trips",
      url: `${this.#baseUrl}/participants.json?${new URLSearchParams(query)}`,
      headers: { Cookie: `sessionid=${token}` },
    });
    if (response.status >= 500) throw new UpstreamError("trips", `participants.json: ${response.status}`);
    // Expired sessions redirect to the login page; non-leaders get a 403.
    if (response.status !== 200) throw new UpstreamError("trips", `participants.json: ${response.status}`, true);
    return participants.parse(await readJson("trips", response)).participants;
  }
}
