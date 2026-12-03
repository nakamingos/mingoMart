import { Inject, Injectable, Logger } from '@nestjs/common';

import { NotificationMessage } from '../models/message.model';

import { AttachmentBuilder, Client, codeBlock, EmbedBuilder, Events, GatewayIntentBits, TextChannel } from 'discord.js';

import { AppConfigService } from '@/config/config.service';

/**
 * Service for interacting with Discord to send notifications
 */
@Injectable()
export class DiscordService {

  /** Discord client instance */
  private client: Client;

  /** The role pinged with each sale, found by name in the channel's server. */
  private readonly SALES_ROLE_NAME = 'salesbot';

  constructor(
    private readonly configSvc: AppConfigService
  ) {}

  /**
   * Initializes the Discord bot client
   * Creates a new client if one doesn't exist and logs in using the bot token
   * @returns Promise that resolves when the bot is ready
   */
  initializeBot(): Promise<void> {
    if (this.client) return Promise.resolve();

    return new Promise((resolve, reject) => {
      this.client = new Client({ intents: [GatewayIntentBits.Guilds] });

      this.client.on(Events.ClientReady, (readyClient) => {
        Logger.debug('Discord bot initialized.', readyClient.user.tag);
        resolve();
      });

      this.client.login(this.configSvc.notifications.discord.botToken);
    })
  }

  /**
   * Posts a notification message to Discord
   * @param data The notification message data containing title, message, link etc
   * @returns Promise that resolves when the message is sent
   */
  async postMessage(data: NotificationMessage): Promise<void> {
    if (!this.configSvc.features.discord) return;

    await this.initializeBot();

    // Get appropriate channel based on chain ID
    const chainId = this.configSvc.chain.chainIdL1;
    const channel = this.client.channels.cache.get(chainId === 1 ? '1376577560003088394' : '1376577560003088394') as TextChannel;
    if (!channel) {
      Logger.error('Discord notification channel not found (is the bot still in the server?)');
      return;
    }

    const exampleEmbed = new EmbedBuilder()
      .setColor(0x5B28FF)
      .setTitle(data.title)
      .setURL(data.link)
      .setDescription(data.codeLanguage ? codeBlock(data.codeLanguage, data.message) : codeBlock(data.message))
      .setFooter({ text: 'Be Rad. Be Comrade. 🫡' });

    // Discord renders this next to the footer text, in each reader's own timezone.
    if (data.timestamp) exampleEmbed.setTimestamp(data.timestamp);

    // Attach the card itself so the embed doesn't depend on externally hosted images.
    const files: AttachmentBuilder[] = [];
    if (data.imageBuffer) {
      const filename = data.filename || 'card.png';
      files.push(new AttachmentBuilder(data.imageBuffer, { name: filename }));
      exampleEmbed.setImage(`attachment://${filename}`);
    } else if (data.imageUrl) {
      exampleEmbed.setImage(data.imageUrl);
    }

    // Ping the sales role in the message itself: mentions inside embeds don't notify anyone.
    const role = channel.guild.roles.cache.find((r) => r.name.toLowerCase() === this.SALES_ROLE_NAME);
    if (!role) Logger.warn(`Discord role @${this.SALES_ROLE_NAME} not found; posting without a ping`);

    await channel.send({
      ...(role && { content: `<@&${role.id}>` }),
      allowedMentions: { roles: role ? [role.id] : [] },
      embeds: [exampleEmbed],
      files,
    });
  }
}

// Bot invite URL
// # https://discord.com/api/oauth2/authorize?client_id=1226779608406294588&permissions=2147485696&scope=bot%20applications.commands
