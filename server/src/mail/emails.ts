import {
  describeBootPref,
  describeBootSize,
  describeItems,
  describeSkiPref,
  formatHeight,
  formatRange,
  formatWeight,
  GENDER_LABEL,
  STATUS_LABEL,
  type AssignedGear,
  type RequestDetails,
  type RequestStatus,
  type ServiceName,
} from "@bcski/shared";
import { sign } from "../crypto.ts";
import type { AdminContact, User } from "../users.ts";
import type { Mailer } from "./mailer.ts";

export type NotificationScope = "requests" | "admin";
export interface UnsubscribeClaim {
  unsubscribe: NotificationScope;
  user: number;
}

const escape = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const multiline = (text: string) => escape(text).replace(/\n/g, "<br>");

type Row = [label: string, value: string];

interface Content {
  subject: string;
  intro: string;
  message?: string | null;
  warning?: string | null;
  rows?: Row[];
  button: { label: string; url: string };
  scope: NotificationScope;
  footer?: string;
}

const BUTTON = "display:inline-block;padding:10px 16px;border-radius:6px;text-decoration:none;font-weight:600;";

function detailRows(details: RequestDetails, self: string): Row[] {
  const rows: [string, string | null][] = [
    ["For", details.renterName ?? self],
    ["Renting", describeItems(details)],
    ["Dates", formatRange(details.trip)],
    ["Gear held", formatRange(details.hold)],
    ["Where", details.destination],
    ["Height", formatHeight(details.heightCm)],
    ["Weight", formatWeight(details.weightKg)],
    ["Gender", GENDER_LABEL[details.gender]],
    ["Boot size", describeBootSize(details)],
    ["Experience", details.experience],
    ["Boot preference", describeBootPref(details.bootPref)],
    [details.equipment === "ski" ? "Ski preference" : "Board preference", describeSkiPref(details.skiPref)],
  ];
  return rows.filter((row): row is Row => row[1] !== null);
}

export function assignedRows(assigned: AssignedGear | null, describe: (id: string) => string): Row[] {
  if (!assigned) return [];
  return [
    ...(assigned.ski ? [["Skis / splitboard", describe(assigned.ski)] as Row] : []),
    ...(assigned.boots ? [["Boots", describe(assigned.boots)] as Row] : []),
    ...(assigned.skins.length > 0 ? [["Skins", assigned.skins.join(", ")] as Row] : []),
  ];
}

export class Emails {
  readonly #mailer: Mailer;
  readonly #appUrl: string;
  readonly #secret: string;

  constructor(mailer: Mailer, appUrl: string, secret: string) {
    this.#mailer = mailer;
    this.#appUrl = appUrl;
    this.#secret = secret;
  }

  #send(
    to: { id: number; email: string },
    { subject, intro, message, warning, rows = [], button, scope, footer }: Content,
  ): void {
    const claim: UnsubscribeClaim = { unsubscribe: scope, user: to.id };
    const token = sign(this.#secret, claim);
    const turnOffUrl = `${this.#appUrl}/unsubscribe#${token}`;
    const unsubscribeUrl = `${this.#appUrl}/api/unsubscribe/one-click?token=${token}`;
    const turnOffLabel = scope === "admin" ? "Turn off admin emails" : "Turn off email notifications";

    const text = [
      intro,
      warning && `Important: ${warning}`,
      message && `Message:\n${message}`,
      rows.map(([label, value]) => `${label}: ${value}`).join("\n"),
      `${button.label}: ${button.url}`,
      footer,
      `${turnOffLabel}: ${turnOffUrl}`,
    ]
      .filter(Boolean)
      .join("\n\n");

    const html = `<!doctype html>
<html lang="en"><body style="margin:0;padding:24px;background:#f5f5f5;font:16px/1.5 -apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1c1c1c">
<div style="max-width:560px;margin:0 auto;padding:24px;background:#fff;border:1px solid #ddd;border-radius:8px">
<p style="margin:0 0 16px">${multiline(intro)}</p>
${warning ? `<p style="margin:0 0 16px;padding:12px 16px;background:#fdf1d6;color:#7a4d00;border-radius:6px"><strong>Important:</strong> ${escape(warning)}</p>` : ""}
${message ? `<div style="margin:0 0 16px;padding:12px 16px;background:#f5f5f5;border-radius:6px">${multiline(message)}</div>` : ""}
${
  rows.length > 0
    ? `<table role="presentation" style="width:100%;margin:0 0 16px;border-collapse:collapse;font-size:14px">${rows
        .map(
          ([label, value]) =>
            `<tr><td style="padding:6px 12px 6px 0;width:120px;color:#666;vertical-align:top">${escape(label)}</td><td style="padding:6px 0;vertical-align:top">${multiline(value)}</td></tr>`,
        )
        .join("")}</table>`
    : ""
}
<p style="margin:0 0 24px"><a href="${escape(button.url)}" style="${BUTTON}background:#1c1c1c;color:#fff">${escape(button.label)}</a></p>
${footer ? `<p style="margin:0 0 16px;font-size:14px;color:#666">${escape(footer)}</p>` : ""}
<p style="margin:0;padding-top:16px;border-top:1px solid #ddd"><a href="${escape(turnOffUrl)}" style="${BUTTON}font-size:14px;font-weight:400;border:1px solid #ccc;color:#444">${turnOffLabel}</a></p>
</div></body></html>`;

    this.#mailer.send({ to: to.email, subject, html, text, unsubscribeUrl });
  }

  login(to: { id: number; email: string }, token: string, next: string | null, siteUrl: string): void {
    const query = next ? `?next=${encodeURIComponent(next)}` : "";
    this.#send(to, {
      subject: "Your sign-in link for MITOC ski reservations",
      intro: "Use this link to sign in. It expires in 30 minutes, so don't forward this email.",
      button: { label: "Sign in", url: `${siteUrl}/login/verify${query}#${token}` },
      scope: "requests",
      footer: "If you didn't ask for this, you can ignore it. Turning off notifications doesn't affect sign-in links.",
    });
  }

  newRequest(
    admins: readonly AdminContact[],
    request: { id: number; details: RequestDetails; requester: Pick<User, "name" | "email"> },
    outstanding: { requested: number; infoRequired: number },
    updated: { reply: string | null } | null,
  ): void {
    const { id, details, requester } = request;
    const counts =
      `${outstanding.requested} request${outstanding.requested === 1 ? " is" : "s are"} waiting for a decision` +
      (outstanding.infoRequired > 0 ? `, and ${outstanding.infoRequired} for more information from the renter.` : ".");
    for (const admin of admins) {
      this.#send(admin, {
        subject: `${updated ? "Updated" : "New"} request #${id}: ${requester.name}, ${formatRange(details.trip)}`,
        intro: `${requester.name} (${requester.email}) ${updated ? "updated their" : "made a new"} reservation request.\n\n${counts}`,
        message: updated?.reply ?? null,
        rows: detailRows(details, "Themselves"),
        button: { label: "Review request", url: `${this.#appUrl}/admin?request=${id}` },
        scope: "admin",
      });
    }
  }

  decision(
    user: User,
    request: {
      id: number;
      status: RequestStatus;
      details: RequestDetails;
      depositWarning: string | null;
      gear: Row[];
    },
    message: string | null,
  ): void {
    if (!user.settings.notifyRequests) return;
    const { id, status, details, gear } = request;
    const dates = formatRange(details.trip);
    const intro: Partial<Record<RequestStatus, string>> = {
      approved: `Your reservation for ${dates} is approved. You can only pick up the gear numbers listed here. To swap something, use Modify reservation on the site.`,
      denied: `Your reservation request for ${dates} was denied.`,
      info_required: `We need more information about your reservation request for ${dates}. Please open it, update it and send it back.`,
    };
    this.#send(user, {
      subject: `Request #${id}: ${STATUS_LABEL[status].toLowerCase()}`,
      intro: intro[status] ?? `Your request for ${dates} was updated.`,
      message,
      warning: request.depositWarning,
      rows: [...gear, ...detailRows(details, "You")],
      button: {
        label: status === "info_required" ? "Update request" : "View reservations",
        url: status === "info_required" ? `${this.#appUrl}/requests/${id}/edit` : `${this.#appUrl}/`,
      },
      scope: "requests",
    });
  }

  connectionLost(admins: readonly AdminContact[], service: ServiceName): void {
    const [site, effect] =
      service === "trips"
        ? ["MITOC Trips", "Until it's renewed, nobody except admins can sign in."]
        : ["the gear database", "Until it's renewed, gear can't be browsed, reserved or approved."];
    for (const admin of admins) {
      this.#send(admin, {
        subject: `Ski reservations lost its connection to ${site}`,
        intro: `The token for ${site} has stopped working, probably because it expired. ${effect}`,
        button: { label: "Renew it", url: `${this.#appUrl}/admin/connections` },
        scope: "admin",
      });
    }
  }
}
