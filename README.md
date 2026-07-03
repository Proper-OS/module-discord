# ProperOS Discord Module

The **Discord Platform Module** for [ProperOS](https://github.com/Proper-OS/ProperOS) —
the reference implementation every future platform module (Slack, Telegram, …)
is modeled on. It bridges Discord to the ProperOS AI router and event bus, and
hosts plugins that add slash commands.

What it does:

- **Runs one bot or many.** `DISCORD_TOKEN` is the default bot; every
  `DISCORD_TOKEN__<NAME>` (e.g. `DISCORD_TOKEN__MUSIC`) runs another —
  registered on the ProperOS Credentials page, which shows each bot's name
  and avatar. All bots share this module's plugins, slash commands, AI
  routing, and memory, so one assistant can sit in several voice channels
  of the same guild at once. Each bot answers only its own mentions and
  DMs; a bad token degrades that bot alone, and `proper health` reports
  per-bot gateway status.
- Emits every Discord message as a platform-agnostic
  `platform.message.received` event on the kernel bus.
- Routes mentions and DMs through the Core's AI router (`ctx.ai.handle`) and
  replies with whatever AI provider module is installed, chunking long answers
  at Discord's 2000-character limit.
- **Hosts plugins**: publishes a `DiscordPluginApi` under the conventional
  `discord.plugins` service token so plugins can add slash commands without
  touching discord.js or the kernel.
- Degrades instead of crashing: a missing or bad `DISCORD_TOKEN` shows up in
  `proper health` while the rest of the OS keeps running.
- Declares its credential (`DISCORD_TOKEN`) in `proper.json`, so it appears
  on the ProperOS web interface's central **Credentials** page.
- Ships a module UI (`ui/`) that is its manage page in the ProperOS web
  interface — **the reference implementation of in-module plugin
  management**: installed plugins with enable/disable/remove and embedded
  plugin UIs, plus a Discover section (from the shell's generated
  `discover.json`) with Official/Trusted/Third-party badges and one-click
  install.

## Install

```sh
proper install <path-to-this-module>     # discord.js is npm-installed automatically
```

1. Create an application at <https://discord.com/developers/applications>, add
   a bot, and enable the **Message Content** intent.
2. Invite it to your server with the `bot` and `applications.commands` scopes.
3. Set the token and start:

```sh
DISCORD_TOKEN=your-token proper start
```

The bot answers mentions and DMs through whatever AI provider module is
installed (try `echo-ai` from the ProperOS examples for a zero-key smoke test).

## The plugin API

Slash commands come from **plugins** — modules whose `proper.json` sets
`"host": "discord"`. A plugin receives this module's published API as
`ctx.host`:

```ts
interface DiscordPluginApi {
  /** Register a slash command. Call during plugin initialize —
      commands are pushed to Discord once, when the gateway connects. */
  registerSlashCommand(def: SlashCommandDef, handler: (invocation: SlashInvocation) => void | Promise<void>): void;
  /** Route a prompt through the ProperOS AI router; resolves to the answer text. */
  ask(prompt: { text: string; userId?: string; channelId?: string; sessionId?: string }): Promise<string>;
}

interface SlashCommandDef {
  name: string;          // lowercase, 1–32 chars
  description: string;
  options?: { name: string; description: string; type: 'string' | 'integer' | 'boolean' | 'user' | 'channel'; required?: boolean }[];
}

interface SlashInvocation {
  commandName: string;
  userId: string;
  channelId: string;
  guildId?: string;
  option(name: string): string | number | boolean | undefined;
  reply(text: string): Promise<void>;   // long text is chunked automatically
}
```

The dispatcher defers every interaction before running the handler (Discord's
3-second acknowledgement deadline — AI answers routinely take longer), and
turns handler failures into an apology instead of a crash.

See [`plugin-discord-slash-commands`](https://github.com/Proper-OS/plugin-discord-slash-commands)
for the complete runnable plugin (`/ping` and `/ask`), and the
[ProperOS module development guide](https://github.com/Proper-OS/ProperOS/blob/main/docs/module-development.md)
for the general module/plugin contracts.

## Development

This repo is developed as a git submodule of the
[ProperOS superproject](https://github.com/Proper-OS/ProperOS) (at
`modules/discord`), where the npm workspace provides `@properos/sdk` and the
build. From the superproject root:

```sh
npm install
npm run build
node --test modules/discord/test/*.test.ts
```

The tests exercise the message handler and slash dispatcher through structural
seams (`IncomingMessage`, `SlashInvocation`) — no Discord connection needed.
