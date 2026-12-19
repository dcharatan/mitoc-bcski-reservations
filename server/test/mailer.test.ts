import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backgroundMailer, type Email } from "../src/mail/mailer.ts";

const email: Email = { to: "robin@example.com", subject: "Hi", html: "", text: "", unsubscribeUrl: "https://x.test" };

describe("sending email in the background", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("tries again after a failure, until it works", async () => {
    const send = vi.fn<(email: Email) => Promise<void>>().mockRejectedValueOnce(new Error("busy")).mockResolvedValue();
    backgroundMailer(send, [1_000, 5_000]).send(email);
    await vi.advanceTimersByTimeAsync(999);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("gives up in the end", async () => {
    const send = vi.fn<(email: Email) => Promise<void>>().mockRejectedValue(new Error("down"));
    backgroundMailer(send, [1_000, 5_000]).send(email);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).toHaveBeenCalledTimes(3);
  });
});
