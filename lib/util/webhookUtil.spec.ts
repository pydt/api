import 'reflect-metadata';
import { expect } from 'chai';
import { describe, it } from 'mocha';
import { HttpResponseError } from '../../api/framework';
import { isDiscordWebhook, validateDiscordUserId, validateWebhookUrl } from './webhookUtil';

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

describe('validateDiscordUserId', () => {
  it('clears on blank', () => {
    expect(validateDiscordUserId('')).to.eq('');
    expect(validateDiscordUserId(undefined)).to.eq('');
  });

  it('accepts an ID, also pasted as a mention', () => {
    expect(validateDiscordUserId(' 80351110224678912 ')).to.eq('80351110224678912');
    expect(validateDiscordUserId('<@80351110224678912>')).to.eq('80351110224678912');
    expect(validateDiscordUserId('<@!80351110224678912>')).to.eq('80351110224678912');
  });

  for (const bad of ['bob', '@bob', 'bob#1234', '12345', '80351110224678912x']) {
    it(`rejects ${JSON.stringify(bad)}`, () => {
      expect(() => validateDiscordUserId(bad))
        .to.throw(HttpResponseError)
        .with.property('statusCode', 400);
    });
  }
});

describe('isDiscordWebhook', () => {
  it('recognizes Discord webhook URLs', () => {
    expect(isDiscordWebhook('https://discord.com/api/webhooks/1/abc')).to.eq(true);
    expect(isDiscordWebhook('https://discordapp.com/api/webhooks/1/abc')).to.eq(true);
    expect(isDiscordWebhook('https://ptb.discord.com/api/webhooks/1/abc')).to.eq(true);
  });

  it('ignores everything else', () => {
    expect(isDiscordWebhook('https://notdiscord.com/api/webhooks/1/abc')).to.eq(false);
    expect(isDiscordWebhook('https://discord.com.evil.net/api/webhooks/1')).to.eq(false);
    expect(isDiscordWebhook('https://my-relay.example/discord')).to.eq(false);
    expect(isDiscordWebhook('not a url')).to.eq(false);
  });
});
