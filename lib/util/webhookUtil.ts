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

/**
 * Checks a Discord user ID from the profile form: blank clears it (returns ''), otherwise it must be
 * the 17-20 digit number Discord shows under Copy User ID. A leading "@" or "<@...>" is stripped,
 * since people paste mentions.
 */
export function validateDiscordUserId(value?: string): string {
  const trimmed = (value || '')
    .trim()
    .replace(/^<@!?(\d+)>$/, '$1')
    .replace(/^@/, '');

  if (!trimmed) {
    return '';
  }

  if (!/^\d{17,20}$/.test(trimmed)) {
    throw new HttpResponseError(
      400,
      "The Discord user ID must be the long number from Discord's Copy User ID (not your username)."
    );
  }

  return trimmed;
}

/** Whether a webhook URL posts to Discord, so the message can use Discord's mention syntax. */
export function isDiscordWebhook(url: string): boolean {
  try {
    const { hostname, pathname } = new URL(url);
    return /(^|\.)discord(app)?\.com$/i.test(hostname) && pathname.startsWith('/api/webhooks/');
  } catch {
    return false;
  }
}
