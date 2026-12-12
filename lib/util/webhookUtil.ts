import { HttpResponseError } from '../../api/framework';

/**
 * Checks a webhook URL from a game or profile form. Blank clears the webhook (returns ''),
 * undefined stays undefined ("not sent"). Anything else must be an http(s) URL: browsers and
 * password managers have been autofilling the game name into the field, and those values were
 * silently ignored when turns were sent.
 */
export function validateWebhookUrl(value?: string): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  const trimmed = value.trim();

  if (!trimmed) {
    return '';
  }

  let url: URL;

  try {
    url = new URL(trimmed);
  } catch {
    url = undefined;
  }

  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:') || !url.hostname) {
    throw new HttpResponseError(
      400,
      'The webhook URL must be a full web address starting with https:// (or leave it blank).'
    );
  }

  return trimmed;
}
