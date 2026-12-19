import nodemailer from "nodemailer";
import { backgroundMailer, unsubscribeHeaders, type Mailer } from "../mail/mailer.ts";

export function smtpMailer(url: string, from: string): Mailer {
  const transport = nodemailer.createTransport(url);
  return backgroundMailer(
    (email) =>
      transport.sendMail({
        from,
        to: email.to,
        subject: email.subject,
        html: email.html,
        text: email.text,
        headers: unsubscribeHeaders(email),
      }),
    [5_000, 60_000, 300_000],
  );
}
