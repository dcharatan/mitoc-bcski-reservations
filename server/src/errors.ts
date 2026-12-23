import type { FieldErrors, ServiceName } from "@bcski/shared";

/** An error whose message is meant to be read by the user. */
export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fields: FieldErrors | undefined;

  constructor(status: number, code: string, message: string, fields?: FieldErrors) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

export const notFound = () => new AppError(404, "not_found", "That doesn't exist, or you can't see it.");

/** The gear DB turned down a change. What it said is only for admins and the logs. */
export class RejectedError extends AppError {
  readonly detail: string;

  constructor(detail: string) {
    super(502, "geardb_rejected", "The gear database didn't accept this change. Please contact the admins.");
    this.detail = detail;
  }
}

const SITE: Record<ServiceName, string> = { trips: "MITOC Trips", geardb: "the gear database" };

/** Talking to the trips site or the gear DB went wrong. */
export class UpstreamError extends AppError {
  readonly service: ServiceName;
  /** The stored token is missing, expired or lacks permission: an admin has to replace it. */
  readonly needsToken: boolean;

  constructor(service: ServiceName, detail: string, needsToken = false) {
    super(
      503,
      needsToken ? "upstream_token" : "upstream_unavailable",
      needsToken
        ? `This site isn't connected to ${SITE[service]}. An admin needs to sign in with their admin address and connect it.`
        : `Couldn't reach ${SITE[service]}. Please try again in a few minutes.`,
    );
    this.service = service;
    this.needsToken = needsToken;
    this.cause = detail;
  }
}
