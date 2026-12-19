export interface Email {
  to: string;
  subject: string;
  html: string;
  text: string;
  /** One-click unsubscribe address for mail clients (RFC 8058). */
  unsubscribeUrl: string;
}

export interface Mailer {
  send(email: Email): void;
}

export const unsubscribeHeaders = ({ unsubscribeUrl }: Email) => ({
  "List-Unsubscribe": `<${unsubscribeUrl}>`,
  "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
});

/** For development. */
export const consoleMailer: Mailer = {
  send: ({ to, subject, text }) => console.log(`\n--- Email to ${to}: ${subject}\n${text}\n---\n`),
};

/**
 * Sends in the background: a slow mail server shouldn't hold up, or fail, the request that caused the email.
 * After each failure it waits for the next of `retryDelaysMs`, then tries again.
 */
export function backgroundMailer(send: (email: Email) => Promise<unknown>, retryDelaysMs: readonly number[]): Mailer {
  const attempt = async (email: Email, tries = 0): Promise<void> => {
    try {
      await send(email);
    } catch (error) {
      console.error(`Email "${email.subject}" failed (attempt ${tries + 1}):`, error);
      const delay = retryDelaysMs[tries];
      if (delay !== undefined) setTimeout(() => void attempt(email, tries + 1), delay);
    }
  };
  return { send: (email) => void attempt(email) };
}
