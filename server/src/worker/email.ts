import { backgroundMailer, unsubscribeHeaders, type Mailer } from "../mail/mailer.ts";

/** "Name <address>" or just an address, the way Cloudflare wants it. */
function parseAddress(address: string): string | { name: string; email: string } {
  const match = /^\s*(.+?)\s*<(.+)>\s*$/.exec(address);
  return match ? { name: match[1]!.replace(/^"(.*)"$/, "$1"), email: match[2]! } : address;
}

export function cloudflareMailer(binding: SendEmail, from: string): Mailer {
  const sender = parseAddress(from);
  return backgroundMailer(
    (email) =>
      binding.send({
        from: sender,
        to: email.to,
        subject: email.subject,
        html: email.html,
        text: email.text,
        headers: unsubscribeHeaders(email),
      }),
    // Altogether less than the 70 seconds after which an idle Durable Object may be shut down.
    [2_000, 15_000, 40_000],
  );
}
