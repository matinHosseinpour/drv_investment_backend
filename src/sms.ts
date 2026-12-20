import {Injectable} from '@nestjs/common';

export type SmsResult = 'accepted' | 'rejected' | 'unknown';
const endpoint = 'https://hamsafar.me/api/pms/v1/send-sms';

// The provider does not document an idempotency key. A timeout is not a rejection.
export async function sendSms(
  token: string,
  phone: string,
  message: string,
  transport: typeof fetch = fetch,
): Promise<SmsResult> {
  if (!token || !/^09[0-9]{9}$/.test(phone) || !message.trim()) return 'rejected';
  try {
    const response = await transport(endpoint, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: {Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Accept: 'application/json'},
      body: JSON.stringify({hotel_id: 7, phone, message}),
    });
    if (response.status >= 400 && response.status < 500 && response.status !== 408) return 'rejected';
    if (!response.ok) return 'unknown';
    const data: any = await response.json();
    if (!data || typeof data !== 'object' || Array.isArray(data)) return 'unknown';
    const status = String(data.status).toLowerCase();
    if (
      data.success === false ||
      data.status === false ||
      ['0', 'error', 'failed', 'failure', 'rejected'].includes(status) ||
      data.error ||
      (Array.isArray(data.errors) ? data.errors.length : data.errors && Object.keys(data.errors).length)
    )
      return 'rejected';
    if (
      data.success === true ||
      data.status === true ||
      ['success', 'sent', 'ok', 'accepted', 'queued', '200', '1'].includes(status) ||
      data.message_id ||
      data.data?.message_id
    )
      return 'accepted';
  } catch {
    /* Never log the body, authorization header, phone or upstream error. */
  }
  return 'unknown';
}

@Injectable()
export class HamsafarSms {
  private readonly token = process.env.NODE_ENV === 'test' ? '' : process.env.CHART_SMS_TOKEN?.trim() || '';
  get ready() {
    return !!this.token;
  }
  send(phone: string, message: string) {
    return sendSms(this.token, phone, message);
  }
}
