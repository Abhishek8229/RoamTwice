import nodemailer from 'nodemailer';
import type { Env } from '../env';

export interface Mailer {
  send(to: string, subject: string, text: string, html?: string): Promise<void>;
}

/** SMTP mailer. Locally this is Mailpit (http://localhost:28025); production uses a configured provider. */
export function createMailer(
  env: Env,
  log: { info: (o: object, m: string) => void; error: (o: object, m: string) => void },
): Mailer {
  const transport = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASSWORD } : undefined,
  });
  return {
    async send(to, subject, text, html) {
      try {
        await transport.sendMail({ from: env.MAIL_FROM, to, subject, text, html });
        // Never log message bodies: they contain one-time links.
        log.info({ subject }, 'mail sent');
      } catch (err) {
        log.error({ err: (err as Error).message, subject }, 'mail failed');
        throw err;
      }
    },
  };
}
