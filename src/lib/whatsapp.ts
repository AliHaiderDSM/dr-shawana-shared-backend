import { env } from '../config/env';
import { logger } from './logger';

interface GraphAnswer {
  messages?: { id?: string }[];
  error?: { code?: number; error_subcode?: number; type?: string };
}

export const whatsappEnabled = () => Boolean(env.WHATSAPP_PHONE_NUMBER_ID && env.WHATSAPP_ACCESS_TOKEN);

export async function sendWhatsappCode(phone: string, code: string): Promise<boolean> {
  if (!whatsappEnabled()) return false;
  try {
    const response = await fetch(
      `https://graph.facebook.com/${env.WHATSAPP_API_VERSION}/${env.WHATSAPP_PHONE_NUMBER_ID}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: phone.replace(/\D/g, ''),
          type: 'template',
          template: {
            name: env.WHATSAPP_OTP_TEMPLATE,
            language: { code: env.WHATSAPP_OTP_LANGUAGE },
            components: [
              { type: 'body', parameters: [{ type: 'text', text: code }] },
              { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] },
            ],
          },
        }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    const answer = (await response.json().catch(() => null)) as GraphAnswer | null;
    if (response.ok && answer?.messages?.[0]?.id) return true;
    logger.error(
      {
        status: response.status,
        whatsappCode: answer?.error?.code,
        whatsappSubcode: answer?.error?.error_subcode,
        whatsappType: answer?.error?.type,
      },
      'WhatsApp did not accept the login code',
    );
    return false;
  } catch (err) {
    logger.error({ err }, 'WhatsApp could not be reached');
    return false;
  }
}
