import type { GearItem } from "./gear.ts";
import type { FieldErrors, ProfileInput, RequestDetails, RequestInput, RequestStatus } from "./request.ts";

export interface SettingsDto {
  /** Emails about your own requests. */
  notifyRequests: boolean;
  /** Emails about everyone's requests. Only means something for admins. */
  notifyAdmin: boolean;
}

export interface AuthConfigDto {
  /** For Cloudflare's spam check on the sign-in page. Null if it's off. */
  turnstileSiteKey: string | null;
}

export interface MeDto {
  email: string;
  name: string;
  isAdmin: boolean;
  settings: SettingsDto;
  savedProfile: ProfileInput | null;
}

export interface GearListDto {
  /** Everything that can be reserved. */
  items: GearItem[];
  broken: GearItem[];
  fetchedAt: string;
  /** True when the gear DB couldn't be reached and this is an older copy. */
  stale: boolean;
}

export interface AssignedGear {
  ski: string | null;
  boots: string | null;
  skins: string[];
  /** Total deposit in dollars, as the gear DB will ask for at checkout. */
  deposit: number;
}

export interface GearSummary {
  id: string;
  model: string;
  size: string;
}

export interface RequestEventDto {
  at: string;
  by: string;
  action: string;
  message: string | null;
}

export interface RequestDto {
  id: number;
  status: RequestStatus;
  createdAt: string;
  details: RequestDetails;
  /** What was typed, for editing. */
  input: RequestInput;
  /** The most recent message from an admin. */
  adminMessage: string | null;
  assigned: AssignedGear | null;
  /** Set when the renter has to bring checks for the deposit. */
  depositWarning: string | null;
  events: RequestEventDto[];
}

export interface AdminRequestDto extends RequestDto {
  /** Goes up with every edit by the renter. Decisions have to say which one they're about. */
  revision: number;
  requester: { name: string; email: string };
  /** Approved here, but its approval has since disappeared from the gear DB. */
  approvalMissing: boolean;
}

export interface GeardbPersonDto {
  id: number;
  name: string;
  email: string;
  membershipExpires: string | null;
  waiverExpires: string | null;
}

/** Everything an admin needs to decide on one request. */
export interface ReviewDto {
  person: GeardbPersonDto | null;
  /** Why there's no `person`. */
  personProblem: string | null;
  /** Suggestions when there's no `person`. */
  candidates: GeardbPersonDto[];
  /** Items that satisfy the request and are free, best first. */
  suggestedSkis: string[];
  suggestedBoots: string[];
  /** Every free pair of boots. Free skis are the keys of `skins`. */
  freeBoots: string[];
  /** Skins by ski ID, with a problem if they can't go out with it. */
  skins: Record<string, { ids: string[]; problem: string | null }>;
  /** Approvals made by gear type rather than for a specific item, which can't be checked for conflicts. */
  typeApprovals: string[];
}

export interface ApproveInput {
  /** The version of the request that the admin was looking at. */
  revision: number;
  ski: string | null;
  boots: string | null;
  message: string;
  withoutSkins: boolean;
  /** Gear DB person to use when the review didn't find one. */
  personId: number | null;
}

export type ServiceName = "trips" | "geardb";

export interface ConnectionDto {
  service: ServiceName;
  configured: boolean;
  ok: boolean;
  /** Whose account the token belongs to, when the site tells us. */
  account: string | null;
  error: string | null;
  updatedBy: string | null;
  updatedAt: string | null;
  checkedAt: string | null;
}

export interface GearReportDto {
  skisWithoutSkins: GearSummary[];
  /** Skis whose skins exist but are broken or missing. */
  skisWithUnusableSkins: { ski: string; skins: string[] }[];
  skisWithMultipleSkins: { ski: string; skins: string[] }[];
  skinsForUnknownSkis: { skins: string; refersTo: string[] }[];
  unreadableSizes: GearSummary[];
}

export interface ApiError {
  error: string;
  message: string;
  fields?: FieldErrors;
}
