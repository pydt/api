import 'reflect-metadata';
import { expect } from 'chai';
import { describe, it } from 'mocha';
import { HttpResponseError } from '../../api/framework';
import { validateWebhookUrl } from './webhookUtil';

describe('validateWebhookUrl', () => {
  it('leaves an unsent value undefined', () => {
    expect(validateWebhookUrl(undefined)).to.eq(undefined);
  });

  it('turns blank into an empty string, which clears the webhook', () => {
    expect(validateWebhookUrl('')).to.eq('');
    expect(validateWebhookUrl('   ')).to.eq('');
  });

  it('accepts and trims http(s) URLs', () => {
    expect(validateWebhookUrl(' https://discord.com/api/webhooks/1/abc ')).to.eq(
      'https://discord.com/api/webhooks/1/abc'
    );
    expect(validateWebhookUrl('http://192.168.1.5:8080/hook')).to.eq(
      'http://192.168.1.5:8080/hook'
    );
  });

  for (const bad of [
    'My Game Name',
    "Bob's Game",
    'discord.com/api/webhooks/1/abc',
    'ftp://x.com/a',
    'javascript:alert(1)'
  ]) {
    it(`rejects ${JSON.stringify(bad)}`, () => {
      expect(() => validateWebhookUrl(bad))
        .to.throw(HttpResponseError)
        .with.property('statusCode', 400);
    });
  }
});
