export interface PrivateUserData {
  steamId: string;
  emailAddress?: string;
  newTurnEmails?: boolean;
  webhookUrl?: string;
  // Discord user ID (a 17-20 digit snowflake), used to mention the player in Discord webhook posts
  discordUserId?: string;
  webPushSubscriptions?: WebPushSubscription[];
  newGameEmails?: boolean;
  newGameEmailsWithPasswords?: boolean;
  newGameEmailTypes?: string[];
  newGameEmailFilter?: string;
  lastTurnIpAddress?: string;
  tokenNonce?: number;
}

export interface WebPushSubscription {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
}
