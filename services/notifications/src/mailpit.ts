import nodemailer from 'nodemailer';

type Recipient = { Email: string; Name?: string };
type MailpitMessage = {
  From: Recipient;
  To: Recipient[];
  Subject: string;
  Text: string;
  HTML: string;
  Headers: Record<string, string>;
};

const sendUrl = process.env.MAILPIT_SEND_URL ?? 'http://localhost:8025/api/v1/send';
const fromEmail = process.env.NOTIFICATION_FROM_EMAIL ?? 'no-reply@uch-fyd.local';
const fromName = process.env.NOTIFICATION_FROM_NAME ?? 'UCH-FyD';

// Si hay SMTP_HOST se envía por SMTP (producción); si no, se usa la API de Mailpit (desarrollo).
const smtpTransport = process.env.SMTP_HOST
  ? nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT ?? 587),
    // Puerto 465 usa TLS directo; 587 negocia STARTTLS. Se puede forzar con SMTP_SECURE.
    secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : Number(process.env.SMTP_PORT ?? 587) === 465,
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } : undefined,
    connectionTimeout: 10_000,
    socketTimeout: 10_000,
  })
  : null;

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);
}

export async function sendOrderEmail(input: {
  eventId: string;
  eventType: 'ORDER_CONFIRMED' | 'ORDER_CANCELLED';
  orderId: string;
  recipientEmail: string;
  recipientName: string;
  totalAmount: string;
  currency: string;
  items: Array<{ name: string; quantity: number; unitPrice: string; lineTotal: string }>;
}): Promise<string | null> {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.recipientEmail)) {
    throw new Error('El evento tiene un correo de destino inválido.');
  }
  const confirmed = input.eventType === 'ORDER_CONFIRMED';
  const title = confirmed ? 'Pedido confirmado' : 'Pedido cancelado';
  const greeting = input.recipientName ? `Hola ${input.recipientName},` : 'Hola,';
  const lines = input.items.map(item => `• ${item.quantity} × ${item.name} — ${input.currency} ${item.lineTotal}`);
  const text = [greeting, '', confirmed
    ? `Confirmamos tu pedido ${input.orderId}.`
    : `Tu pedido ${input.orderId} fue cancelado y el stock fue restituido.`,
  '', ...lines, '', `Total: ${input.currency} ${input.totalAmount}`, '', 'UCH-FyD'].join('\n');
  const htmlItems = input.items.map(item => `<li>${item.quantity} × ${escapeHtml(item.name)} — ${escapeHtml(input.currency)} ${escapeHtml(item.lineTotal)}</li>`).join('');
  const html = `<div style="font-family:Arial,sans-serif;color:#20242e"><p>${escapeHtml(greeting)}</p><h1>${title}</h1><p>${confirmed ? 'Confirmamos' : 'Cancelamos'} tu pedido <strong>${escapeHtml(input.orderId)}</strong>.</p><ul>${htmlItems}</ul><p>Total: <strong>${escapeHtml(input.currency)} ${escapeHtml(input.totalAmount)}</strong></p><p>UCH-FyD</p></div>`;
  const message: MailpitMessage = {
    From: { Email: fromEmail, Name: fromName },
    To: [{ Email: input.recipientEmail, Name: input.recipientName }],
    Subject: `${title} · ${input.orderId.slice(0, 8)}`,
    Text: text,
    HTML: html,
    Headers: { 'X-Event-ID': input.eventId },
  };
  // Resend por API HTTP: Railway Hobby bloquea el SMTP saliente, pero HTTPS sí funciona.
  if (process.env.RESEND_API_KEY) {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        // Evita enviar duplicados si el worker reintenta el mismo evento.
        'idempotency-key': input.eventId,
      },
      body: JSON.stringify({
        from: `${fromName} <${fromEmail}>`,
        to: [input.recipientEmail],
        subject: message.Subject,
        text,
        html,
        headers: message.Headers,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const responseBody = await response.text();
    if (!response.ok) throw new Error(`Resend respondió ${response.status}: ${responseBody.slice(0, 300)}`);
    try {
      return (JSON.parse(responseBody) as { id?: string }).id ?? null;
    } catch {
      return null;
    }
  }
  if (smtpTransport) {
    const info = await smtpTransport.sendMail({
      from: { name: fromName, address: fromEmail },
      to: { name: input.recipientName, address: input.recipientEmail },
      subject: message.Subject,
      text,
      html,
      headers: message.Headers,
    });
    return info.messageId ?? null;
  }
  const response = await fetch(sendUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(message),
    signal: AbortSignal.timeout(10_000),
  });
  const responseBody = await response.text();
  if (!response.ok) throw new Error(`Mailpit respondió ${response.status}: ${responseBody.slice(0, 300)}`);
  try {
    const result = JSON.parse(responseBody) as { ID?: string; id?: string };
    return result.ID ?? result.id ?? null;
  } catch {
    return null;
  }
}
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const envPath = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(envPath)) process.loadEnvFile(envPath);

