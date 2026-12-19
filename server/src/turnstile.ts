import { z } from "zod";
import { AppError } from "./errors.ts";

export const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com";
const VERIFY_URL = `${TURNSTILE_ORIGIN}/turnstile/v0/siteverify`;

const answer = z.object({ success: z.boolean(), "error-codes": z.array(z.string()).default([]) });

/** Ask Cloudflare whether the widget on the sign-in page let this visitor through. Each token works once. */
export async function checkTurnstile(secret: string, token: string | null): Promise<void> {
  const failed = () => new AppError(403, "turnstile", "Couldn't confirm that you're not a bot. Please try again.");
  if (!token) throw failed();

  let result: z.infer<typeof answer>;
  try {
    const response = await fetch(VERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret, response: token }),
      signal: AbortSignal.timeout(10_000),
    });
    result = answer.parse(await response.json());
    // Not the visitor's fault.
    const broken = result["error-codes"].filter((code) => /secret|internal|bad-request/.test(code));
    if (broken.length > 0) throw new Error(`Turnstile: ${broken.join(", ")}`);
  } catch (error) {
    console.error("Couldn't verify a Turnstile token.", error);
    throw new AppError(
      503,
      "turnstile_unavailable",
      "The spam check isn't working. Please try again in a few minutes.",
    );
  }
  if (!result.success) throw failed();
}
