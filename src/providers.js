import nodemailer from 'nodemailer';

/** Each sender resolves when the provider accepts the message and throws otherwise. */
export function makeSenders(env = process.env) {
  async function post(url, headers, form) {
    let r;
    try { r = await fetch(url, { method: 'POST', headers, body: new URLSearchParams(form), signal: AbortSignal.timeout(20000) }); }
    catch { throw new Error('No reply from the provider. It may or may not have been sent.'); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.message || `Provider error ${r.status}`);
    return j;
  }
  const twilio = (form) => post(`https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Messages.json`,
    { Authorization: `Basic ${Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString('base64')}` }, form);

  const senders = {};
  if (env.SMS_PROVIDER === 'twilio') {
    senders.sms = (m) => twilio({ To: m.to, From: env.TWILIO_SMS_FROM, Body: m.body });
  } else if (env.SMS_PROVIDER === 'africastalking') {
    const host = env.AT_USERNAME === 'sandbox' ? 'api.sandbox.africastalking.com' : 'api.africastalking.com';
    senders.sms = async (m) => {
      const j = await post(`https://${host}/version1/messaging`, { apiKey: env.AT_API_KEY, Accept: 'application/json' },
        { username: env.AT_USERNAME, to: m.to, message: m.body, ...(env.AT_SENDER_ID && { from: env.AT_SENDER_ID }) });
      const r = j.SMSMessageData?.Recipients?.[0];
      if (!r || ![100, 101, 102].includes(r.statusCode)) throw new Error(r?.status || j.SMSMessageData?.Message || 'Rejected by provider');
    };
  } else if (env.SMS_PROVIDER) throw new Error(`Unknown SMS_PROVIDER "${env.SMS_PROVIDER}"`);

  if (env.TWILIO_WHATSAPP_FROM && env.TWILIO_WHATSAPP_CONTENT_SID) {
    // WhatsApp templates reject line breaks inside variables.
    senders.whatsapp = (m) => twilio({ To: `whatsapp:${m.to}`, From: `whatsapp:${env.TWILIO_WHATSAPP_FROM}`,
      ContentSid: env.TWILIO_WHATSAPP_CONTENT_SID, ContentVariables: JSON.stringify({ 1: m.body.replace(/\s+/g, ' ') }) });
  }
  if (env.SMTP_URL) {
    const mail = nodemailer.createTransport(env.SMTP_URL);
    senders.email = (m) => mail.sendMail({ from: env.EMAIL_FROM, to: m.to, subject: m.subject, text: m.body });
  }
  return senders;
}
