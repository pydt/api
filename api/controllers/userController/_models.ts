import { Game, User, PrivateUserData } from '../../../lib/models';

export interface GamesByUserResponse {
  data: Game[];
  pollUrl: string;
}

export interface CurrentUserDataWithPud {
  user: User;
  pud: PrivateUserData;
}

export interface SetNotificationEmailBody {
  emailAddress: string;
  newTurnEmails: boolean;
  newGameEmails: boolean;
  newGameEmailsWithPasswords: boolean;
  newGameEmailTypes: string[];
  newGameEmailFilter: string;
}

export interface SetWebhookUrlBody {
  webhookUrl: string;
  /**
   * Discord user ID to mention in Discord webhook posts. Leave out to keep the current one, send
   * an empty string to clear it.
   */
  discordUserId?: string;
}

export interface SetUserInformationBody {
  vacationMode?: boolean;
  timezone?: string;
  comments?: string;
}

export interface SetForumUsernameBody {
  forumUsername: string;
}

export interface SetSubstitutionPrefsBody {
  willSubstituteForGameTypes: string[];
}

export interface DeleteWebPushBody {
  endpoint: string;
}
