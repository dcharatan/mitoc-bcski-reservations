import type { ServiceName } from "@bcski/shared";
import { UpstreamError } from "../errors.ts";

/** A generic identifier; deliberately says nothing about who runs this. */
const USER_AGENT = "bcski-reservations";

export interface UpstreamRequest {
  service: ServiceName;
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

/** Fetch without following redirects: the gear DB answers an expired session with a redirect or a 403. */
export async function request({
  service,
  url,
  method = "GET",
  headers = {},
  body,
}: UpstreamRequest): Promise<Response> {
  try {
    return await fetch(url, {
      method,
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
      headers: { Accept: "application/json", "User-Agent": USER_AGENT, ...headers },
      ...(body !== undefined && { body }),
    });
  } catch (error) {
    throw new UpstreamError(service, `${method} ${new URL(url).pathname}: ${String(error)}`);
  }
}

export async function readJson(service: ServiceName, response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new UpstreamError(service, `Expected JSON from ${new URL(response.url).pathname} (${response.status})`);
  }
}
