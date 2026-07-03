/**
 * ProperOS Discord Platform Module — the reference implementation for all
 * Platform Modules.
 *
 * What a platform module does:
 * 1. Translates platform traffic into platform-agnostic ProperOS events
 *    (`platform.message.received`).
 * 2. Routes user prompts through the Core's AI router (`ctx.ai.handle`) and
 *    delivers the response back on the platform.
 * 3. Degrades instead of crashing: a missing or bad DISCORD_TOKEN surfaces in
 *    health checks while the rest of the OS keeps running.
 * 4. Hosts plugins: publishes {@link DiscordPluginApi} under the conventional
 *    `discord.plugins` token so plugins can add slash commands without ever
 *    touching discord.js or the kernel.
 *
 * Dependency rules on display: `@properos/sdk` is imported as types only
 * (the kernel delivers the live context), while discord.js is a real runtime
 * dependency declared in package.json — the package manager npm-installs it
 * into the installed module.
 */
import {
  ApplicationCommandOptionType,
  Client,
  Events,
  GatewayIntentBits,
  Partials,
  type ChatInputCommandInteraction,
} from 'discord.js';
import type { Logger, ModuleContext, ProperModule, ServiceToken } from '@properos/sdk';

/** The Discord message-length limit. */
const MESSAGE_LIMIT = 2000;

/** Split a reply into Discord-sized chunks. */
export function chunk(text: string, size = MESSAGE_LIMIT): string[] {
  if (text === '') return [''];
  const parts: string[] = [];
  for (let i = 0; i < text.length; i += size) parts.push(text.slice(i, i + size));
  return parts;
}

/**
 * The platform-agnostic shape of an incoming message — the seam that keeps
 * routing logic testable without a Discord connection.
 */
export interface IncomingMessage {
  authorId: string;
  authorIsBot: boolean;
  content: string;
  channelId: string;
  guildId?: string;
  isDM: boolean;
  mentionsBot: boolean;
  reply(text: string): Promise<unknown>;
}

/** The slice of a discord.js Message the adapter needs (structural, for tests). */
interface RawMessage {
  author: { id: string; bot: boolean };
  content: string;
  channelId: string;
  guildId: string | null;
  client: { user: { id: string } | null };
  mentions: { users: { has(id: string): boolean } };
  reply(text: string): Promise<unknown>;
}

function toIncoming(message: RawMessage): IncomingMessage {
  const botId = message.client.user?.id;
  return {
    authorId: message.author.id,
    authorIsBot: message.author.bot,
    content: message.content,
    channelId: message.channelId,
    guildId: message.guildId ?? undefined,
    isDM: message.guildId === null,
    mentionsBot: botId !== undefined && message.mentions.users.has(botId),
    reply: (text) => message.reply(text),
  };
}

/**
 * Every message becomes a `platform.message.received` event; mentions and DMs
 * additionally go through the AI router and get a reply.
 */
export function createMessageHandler(ctx: ModuleContext): (message: IncomingMessage) => Promise<void> {
  return async (message) => {
    if (message.authorIsBot) return;
    await ctx.events.emit('platform.message.received', {
      platform: 'discord',
      userId: message.authorId,
      channelId: message.channelId,
      guildId: message.guildId,
      text: message.content,
    });
    if (!message.isDM && !message.mentionsBot) return;
    const text = message.content.replace(/<@!?\d+>/g, '').trim();
    if (text === '') return;
    try {
      const response = await ctx.ai.handle({
        platform: 'discord',
        text,
        userId: message.authorId,
        channelId: message.channelId,
        sessionId: message.channelId,
        context: { guildId: message.guildId },
      });
      for (const part of chunk(response.text)) await message.reply(part);
    } catch (err) {
      ctx.logger.error('ai routing failed', { channel: message.channelId, error: String(err) });
      await message.reply('Sorry — I could not process that.');
    }
  };
}

// ---------------------------------------------------------------------------
// Slash commands — the plugin API this module hosts.
// ---------------------------------------------------------------------------

/** Option types a slash command may declare — the useful subset of Discord's. */
export type SlashOptionType = 'string' | 'integer' | 'boolean' | 'user' | 'channel';

export interface SlashCommandDef {
  /** Discord command name: lowercase, 1–32 chars, no spaces. */
  name: string;
  description: string;
  options?: {
    name: string;
    description: string;
    type: SlashOptionType;
    required?: boolean;
  }[];
}

/**
 * A slash-command invocation, abstracted away from discord.js — the seam that
 * keeps dispatch testable without a Discord connection, and the only shape
 * plugin handlers ever see.
 */
export interface SlashInvocation {
  readonly commandName: string;
  readonly userId: string;
  readonly channelId: string;
  readonly guildId?: string;
  /** The value of a named option, if the caller provided one. */
  option(name: string): string | number | boolean | undefined;
  /** Acknowledge within Discord's 3s deadline; the dispatcher calls this for you. */
  defer(): Promise<void>;
  /** Reply (or edit the deferred acknowledgement). Long text is chunked automatically. */
  reply(text: string): Promise<void>;
}

export type SlashHandler = (invocation: SlashInvocation) => void | Promise<void>;

/**
 * What this module publishes to its plugins under `pluginApiToken('discord')`.
 * Plugins register slash commands and may route prompts through the ProperOS
 * AI router — nothing else of discord.js or the kernel is reachable.
 */
export interface DiscordPluginApi {
  /**
   * Register a slash command. Call during plugin `initialize` — commands are
   * pushed to Discord once, when the gateway connects; later registrations
   * are logged and ignored.
   */
  registerSlashCommand(def: SlashCommandDef, handler: SlashHandler): void;
  /** Route a prompt through the ProperOS AI router and return the answer text. */
  ask(prompt: { text: string; userId?: string; channelId?: string; sessionId?: string }): Promise<string>;
}

interface RegisteredCommand {
  def: SlashCommandDef;
  handler: SlashHandler;
}

const OPTION_TYPES: Record<SlashOptionType, ApplicationCommandOptionType> = {
  string: ApplicationCommandOptionType.String,
  integer: ApplicationCommandOptionType.Integer,
  boolean: ApplicationCommandOptionType.Boolean,
  user: ApplicationCommandOptionType.User,
  channel: ApplicationCommandOptionType.Channel,
};

/** The registered commands in the JSON shape Discord's API expects. */
function toApplicationCommands(commands: ReadonlyMap<string, RegisteredCommand>): object[] {
  return [...commands.values()].map(({ def }) => ({
    name: def.name,
    description: def.description,
    options: (def.options ?? []).map((option) => ({
      name: option.name,
      description: option.description,
      type: OPTION_TYPES[option.type],
      required: option.required ?? false,
    })),
  }));
}

/**
 * Dispatch one invocation to its registered handler: defer (Discord's 3s
 * acknowledgement deadline — AI answers routinely take longer), run the
 * handler, and turn failures into an apology instead of a crash.
 */
export function createSlashDispatcher(
  commands: ReadonlyMap<string, RegisteredCommand>,
  logger: Logger,
): (invocation: SlashInvocation) => Promise<void> {
  return async (invocation) => {
    const command = commands.get(invocation.commandName);
    if (command === undefined) {
      // a command Discord still knows but no installed plugin handles
      await invocation.reply('That command is not available right now.');
      return;
    }
    await invocation.defer();
    try {
      await command.handler(invocation);
    } catch (err) {
      logger.error('slash command failed', { command: invocation.commandName, error: String(err) });
      await invocation.reply('Sorry — I could not process that.');
    }
  };
}

/** Adapt a live discord.js interaction to the {@link SlashInvocation} seam. */
function toInvocation(interaction: ChatInputCommandInteraction): SlashInvocation {
  let acknowledged = false;
  return {
    commandName: interaction.commandName,
    userId: interaction.user.id,
    channelId: interaction.channelId,
    guildId: interaction.guildId ?? undefined,
    option: (name) => {
      const value = interaction.options.get(name)?.value;
      return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? value : undefined;
    },
    defer: async () => {
      await interaction.deferReply();
      acknowledged = true;
    },
    reply: async (text) => {
      const parts = chunk(text);
      const first = parts.shift() as string;
      if (acknowledged) await interaction.editReply(first);
      else await interaction.reply(first);
      acknowledged = true;
      for (const part of parts) await interaction.followUp(part);
    },
  };
}

// ---------------------------------------------------------------------------
// Bot credentials — one module, many bots.
// ---------------------------------------------------------------------------

export interface BotCredential {
  /** "default" for the bare DISCORD_TOKEN, otherwise the __SUFFIX, lowercased. */
  label: string;
  token: string;
}

/**
 * Every bot this module should run: `DISCORD_TOKEN` (the default bot) plus
 * one per `DISCORD_TOKEN__<NAME>` — the multi-instance credential convention,
 * managed on the ProperOS Credentials page. All bots share the module's
 * plugins, slash commands, AI routing, and memory; running several lets one
 * assistant be in several voice channels of the same guild at once.
 */
export function discoverBotTokens(env: Record<string, string | undefined>): BotCredential[] {
  const bots: BotCredential[] = [];
  const base = env['DISCORD_TOKEN'];
  if (base !== undefined && base !== '') bots.push({ label: 'default', token: base });
  const prefix = 'DISCORD_TOKEN__';
  const named = Object.keys(env)
    .filter((key) => key.startsWith(prefix) && env[key] !== undefined && env[key] !== '')
    .sort();
  for (const key of named) bots.push({ label: key.slice(prefix.length).toLowerCase(), token: env[key] as string });
  return bots;
}

// ---------------------------------------------------------------------------
// The module.
// ---------------------------------------------------------------------------

interface BotState {
  client: Client | null;
  failure: string | null;
}

let ctx: ModuleContext;
let connected = false;
const bots = new Map<string, BotState>();
const commands = new Map<string, RegisteredCommand>();

const discord: ProperModule = {
  initialize(context: ModuleContext): void {
    ctx = context;
    ctx.health.register('gateway', () => {
      if (bots.size === 0) {
        return { status: 'warn', detail: 'idle — set DISCORD_TOKEN (or DISCORD_TOKEN__<NAME>) to connect' };
      }
      let worst: 'ok' | 'warn' | 'fail' = 'ok';
      const parts: string[] = [];
      for (const [label, bot] of bots) {
        if (bot.failure !== null) {
          worst = 'fail';
          parts.push(`${label}: ${bot.failure}`);
        } else if (bot.client?.isReady() === true) {
          parts.push(`${label}: ok (ws ${bot.client.ws.ping}ms)`);
        } else {
          if (worst === 'ok') worst = 'warn';
          parts.push(`${label}: connecting`);
        }
      }
      return { status: worst, detail: parts.join('; ') };
    });
  },

  registerServices(services): void {
    // pluginApiToken('discord') by value — the SDK isn't importable at runtime
    const token: ServiceToken<DiscordPluginApi> = { id: 'discord.plugins' };
    services.registerValue(token, {
      registerSlashCommand(def: SlashCommandDef, handler: SlashHandler): void {
        if (connected) {
          ctx.logger.warn('slash command registered after connect — ignored', { command: def.name });
          return;
        }
        if (commands.has(def.name)) throw new Error(`slash command "${def.name}" is already registered`);
        commands.set(def.name, { def, handler });
      },
      ask: async (prompt) => (await ctx.ai.handle({ platform: 'discord', ...prompt })).text,
    });
  },

  async start(): Promise<void> {
    const credentials = discoverBotTokens(process.env);
    if (credentials.length === 0) {
      ctx.logger.warn('no bot token set — discord module is idle', { hint: 'DISCORD_TOKEN or DISCORD_TOKEN__<NAME>' });
      return;
    }
    const handle = createMessageHandler(ctx);
    const dispatch = createSlashDispatcher(commands, ctx.logger);
    // every bot shares the handlers, plugins, and AI routing; each answers
    // only its own mentions/DMs because the adapter checks its own user id
    await Promise.all(credentials.map(async ({ label, token }) => {
      const state: BotState = { client: null, failure: null };
      bots.set(label, state);
      const c = new Client({
        intents: [
          GatewayIntentBits.Guilds,
          GatewayIntentBits.GuildMessages,
          GatewayIntentBits.MessageContent,
          GatewayIntentBits.DirectMessages,
        ],
        partials: [Partials.Channel], // required to receive DMs
      });
      c.on(Events.MessageCreate, (message) => void handle(toIncoming(message)));
      c.on(Events.InteractionCreate, (interaction) => {
        if (interaction.isChatInputCommand()) void dispatch(toInvocation(interaction));
      });
      c.once(Events.ClientReady, (ready) => {
        connected = true;
        ctx.logger.audit('discord connected', { bot: label, user: ready.user.tag, guilds: ready.guilds.cache.size });
        if (commands.size > 0) {
          ready.application.commands
            .set(toApplicationCommands(commands) as never)
            .then(() => ctx.logger.info('slash commands registered', { bot: label, count: commands.size }))
            .catch((err: unknown) => ctx.logger.error('slash command registration failed', { bot: label, error: String(err) }));
        }
      });
      try {
        await c.login(token);
        state.client = c;
      } catch (err) {
        // degrade, don't crash the OS: surface the failure through health instead
        state.failure = String(err);
        ctx.logger.error('discord login failed', { bot: label, error: state.failure });
        await c.destroy();
      }
    }));
  },

  async stop(): Promise<void> {
    for (const bot of bots.values()) await bot.client?.destroy();
    bots.clear();
    connected = false;
  },
};

export default discord;
