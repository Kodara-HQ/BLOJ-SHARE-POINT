import nodemailer from 'nodemailer';
import type { Logger } from './logger.js';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface Mailer {
  send(message: MailMessage): Promise<void>;
}

export interface SmtpConfig {
  host?: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
  from: string;
}

/** SMTP mailer. Without SMTP_HOST: development logs the message; production refuses (logged). */
export function createMailer(config: SmtpConfig, logger: Logger, nodeEnv: string): Mailer {
  if (!config.host) {
    return {
      async send(message) {
        if (nodeEnv === 'development') {
          logger.warn(
            { to: message.to, subject: message.subject, text: message.text },
            'SMTP not configured — email logged (development only)',
          );
        } else {
          logger.error({ to: message.to, subject: message.subject }, 'SMTP not configured — email NOT sent');
        }
      },
    };
  }
  const transport = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    requireTLS: !config.secure,
    auth: config.user ? { user: config.user, pass: config.pass } : undefined,
  });
  return {
    async send(message) {
      await transport.sendMail({ from: config.from, ...message });
    },
  };
}

/** Test helper: keeps sent messages in memory. */
export class MemoryMailer implements Mailer {
  readonly sent: MailMessage[] = [];
  async send(message: MailMessage): Promise<void> {
    this.sent.push(message);
  }
}
