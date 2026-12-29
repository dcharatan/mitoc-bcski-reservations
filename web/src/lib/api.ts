import type {
  AdminRequestDto,
  Affirmations,
  ApiError,
  ApproveInput,
  AuthConfigDto,
  CalendarDto,
  ConnectionDto,
  FieldErrors,
  GearItem,
  GearListDto,
  GearReportDto,
  MeDto,
  RequestDto,
  RequestInput,
  RequestStatus,
  ReviewDto,
  ServiceName,
  SettingsDto,
} from "@bcski/shared";
import { QueryClient, useQuery } from "@tanstack/react-query";

export class ApiFailure extends Error {
  readonly status: number;
  readonly code: string;
  readonly fields: FieldErrors | undefined;

  constructor(status: number, body: ApiError) {
    super(body.message);
    this.status = status;
    this.code = body.error;
    this.fields = body.fields;
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      ...(body !== undefined && {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    });
  } catch {
    throw new ApiFailure(0, { error: "offline", message: "Couldn't reach the server. Check your connection." });
  }
  const data: unknown = response.status === 204 ? undefined : await response.json().catch(() => undefined);
  if (!response.ok) {
    throw new ApiFailure(
      response.status,
      (data as ApiError | undefined) ?? { error: "error", message: "Something went wrong. Please try again." },
    );
  }
  return data as T;
}

export const api = {
  sendLink: (email: string, next: string | null, turnstile: string | null) =>
    call<void>("POST", "/auth/link", { email, next, turnstile }),
  verify: (token: string) => call<void>("POST", "/auth/verify", { token }),
  logout: () => call<void>("POST", "/auth/logout"),
  updateSettings: (settings: Partial<SettingsDto>) => call<MeDto>("PATCH", "/me/settings", settings),
  unsubscribe: (token: string, on: boolean) =>
    call<{ email: string; scope: "requests" | "admin" }>("POST", "/unsubscribe", { token, on }),

  createRequest: (input: RequestInput, saveProfile: boolean, affirmations: Affirmations) =>
    call<RequestDto>("POST", "/requests", { input, saveProfile, affirmations }),
  updateRequest: (id: number, input: RequestInput, saveProfile: boolean, reply: string, affirmations: Affirmations) =>
    call<RequestDto>("PUT", `/requests/${id}`, { input, saveProfile, reply, affirmations }),
  cancelRequest: (id: number) => call<void>("POST", `/requests/${id}/cancel`),
  modifyRequest: (id: number, gear: { ski: string | null; boots: string | null }) =>
    call<void>("POST", `/requests/${id}/modify`, gear),

  approve: (id: number, input: ApproveInput) => call<void>("POST", `/admin/requests/${id}/approve`, input),
  deny: (id: number, revision: number, message: string) =>
    call<void>("POST", `/admin/requests/${id}/deny`, { revision, message }),
  deleteRequest: (id: number, revision: number, status: RequestStatus) =>
    call<void>("POST", `/admin/requests/${id}/delete`, { revision, status }),
  requestInfo: (id: number, revision: number, message: string) =>
    call<void>("POST", `/admin/requests/${id}/request-info`, { revision, message }),
  saveToken: (service: ServiceName, token: string) =>
    call<ConnectionDto>("PUT", `/admin/connections/${service}`, { token }),
};

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      retry: (count, error) => count < 2 && !(error instanceof ApiFailure && error.status > 0),
    },
  },
});

export const useAuthConfig = () =>
  useQuery({
    queryKey: ["auth-config"],
    queryFn: () => call<AuthConfigDto>("GET", "/auth/config"),
    staleTime: Infinity,
  });
export const useMe = () => useQuery({ queryKey: ["me"], queryFn: () => call<MeDto>("GET", "/me") });
export const useGear = () => useQuery({ queryKey: ["gear"], queryFn: () => call<GearListDto>("GET", "/gear") });
export const useRetiredGear = (enabled: boolean) =>
  useQuery({ queryKey: ["gear", "retired"], queryFn: () => call<GearItem[]>("GET", "/gear/retired"), enabled });
export const useRequests = () =>
  useQuery({ queryKey: ["requests"], queryFn: () => call<RequestDto[]>("GET", "/requests") });
export const useAllRequests = () =>
  useQuery({ queryKey: ["admin", "requests"], queryFn: () => call<AdminRequestDto[]>("GET", "/admin/requests") });
export const useCalendar = () =>
  useQuery({ queryKey: ["admin", "calendar"], queryFn: () => call<CalendarDto>("GET", "/admin/calendar") });
/** An edited request gets a review of its own, so that nothing from the old one sticks around. */
export const useReview = (id: number, revision: number) =>
  useQuery({
    queryKey: ["admin", "review", id, revision],
    queryFn: () => call<ReviewDto>("GET", `/admin/requests/${id}/review`),
  });
export const useConnections = () =>
  useQuery({
    queryKey: ["admin", "connections"],
    queryFn: () => call<ConnectionDto[]>("GET", "/admin/connections"),
  });
export const useGearReport = (enabled: boolean) =>
  useQuery({
    queryKey: ["admin", "gear-report"],
    queryFn: () => call<GearReportDto>("GET", "/admin/gear-report"),
    enabled,
  });
