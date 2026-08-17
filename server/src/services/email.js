import { config } from '../lib/config.js';
import { run, get } from '../db/index.js';
import { randomId } from '../lib/crypto.js';

/**
 * Transactional email service (Phase 1 alternative).
 *
 * All system notifications are routed through a corporate domain via a
 * transactional provider. We never authenticate as - or send from - an
 * individual student's mailbox.
 */

const templates = {
  welcome: (d) => ({
    subject: 'Welcome to the Student Portal',
    body: `Hi ${d.name},

Your student portal account is ready. Your secure, private document
folder has been provisioned automatically - only you and your assigned
counselor can see what you upload there.

Next step: complete your intake form so our team can start building
your university shortlist.

${config.appUrl}

- ${config.email.fromName}`,
  }),
  intake_submitted: (d) => ({
    subject: 'We received your application details',
    body: `Hi ${d.name},

Thanks for submitting your intake form. Our counselors are reviewing
your profile and documents now. You can expect your verified university
shortlist within ${d.slaHours} hours.

- ${config.email.fromName}`,
  }),
  results_published: (d) => ({
    subject: 'Your university shortlist is ready',
    body: `Hi ${d.name},

Good news - a counselor has verified your profile. ${d.matchCount} matching
universities are now visible in your portal.

${config.appUrl}/portal

- ${config.email.fromName}`,
  }),
  review_rejected: (d) => ({
    subject: 'We need a little more information',
    body: `Hi ${d.name},

A counselor reviewed your profile and needs some clarification before we
can finalise your shortlist.

Note from the team: ${d.note || 'Please contact your counselor.'}

- ${config.email.fromName}`,
  }),
};

/** Queue an email and attempt delivery. Failures are recorded, not thrown. */
export async function sendTemplate(toEmail, template, data = {}) {
  const tpl = templates[template];
  if (!tpl) throw new Error(`Unknown email template: ${template}`);
  const { subject, body } = tpl(data);
  const id = randomId('eml');

  run(
    `INSERT INTO email_outbox (id, to_email, subject, body, template, provider)
     VALUES (?, ?, ?, ?, ?, ?)`,
    id,
    toEmail,
    subject,
    body,
    template,
    config.email.provider
  );

  try {
    await deliver(toEmail, subject, body);
    run(`UPDATE email_outbox SET status='sent', sent_at=datetime('now') WHERE id=?`, id);
  } catch (err) {
    run(`UPDATE email_outbox SET status='failed', error=? WHERE id=?`, err.message, id);
    console.error('[email] delivery failed:', err.message);
  }
  return get('SELECT * FROM email_outbox WHERE id = ?', id);
}

async function deliver(to, subject, body) {
  if (config.email.provider === 'sendgrid') {
    if (!config.email.apiKey) throw new Error('SENDGRID_API_KEY is not configured');
    const res = await fetch('https://api.sendgrid.com/v3/mail/send', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.email.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        personalizations: [{ to: [{ email: to }] }],
        from: { email: config.email.from, name: config.email.fromName },
        subject,
        content: [{ type: 'text/plain', value: body }],
      }),
    });
    if (!res.ok) throw new Error(`SendGrid responded ${res.status}: ${await res.text()}`);
    return;
  }
  // Default: log to console so development never silently swallows mail.
  console.log(`\n[email:console] -> ${to}\n  subject: ${subject}\n${body}\n`);
}
