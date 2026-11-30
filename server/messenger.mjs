// Sends a customer message (booking confirmations and reminders for now).
//
//   text   through Twilio when TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM are set
//   email  through Resend when RESEND_API_KEY and EMAIL_FROM are set
//   otherwise nothing is sent: the message is logged as unsent, so nobody is texted by accident
//   while the shop is being set up.
// m: { channel: 'text' | 'email', phone, email, subject, body }
export async function sendMessage(m, env = process.env) {
  try {
    if (m.channel === 'text' && m.phone && env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_FROM) {
      const auth = 'Basic ' + btoa(env.TWILIO_ACCOUNT_SID + ':' + env.TWILIO_AUTH_TOKEN);
      const r = await fetch('https://api.twilio.com/2010-04-01/Accounts/' + env.TWILIO_ACCOUNT_SID + '/Messages.json', {
        method: 'POST', headers: { authorization: auth, 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ To: m.phone, From: env.TWILIO_FROM, Body: m.body })
      });
      if (!r.ok) throw new Error('Twilio ' + r.status + ': ' + (await r.text()).slice(0, 200));
      return { sent: true };
    }
    if (m.email && env.RESEND_API_KEY && env.EMAIL_FROM) {
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST', headers: { authorization: 'Bearer ' + env.RESEND_API_KEY, 'content-type': 'application/json' },
        body: JSON.stringify({ from: env.EMAIL_FROM, to: m.email, subject: m.subject || 'Incognito Menswear', text: m.body })
      });
      if (!r.ok) throw new Error('Resend ' + r.status + ': ' + (await r.text()).slice(0, 200));
      return { sent: true };
    }
    return { sent: false, configured: false, error: 'No text or email service set up: message logged, not sent' };
  } catch (e) {
    return { sent: false, configured: true, error: e.message };   // a real failure: the outbox retries it
  }
}
