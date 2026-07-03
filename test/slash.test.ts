import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Logger } from '@properos/sdk';
import { createSlashDispatcher, type SlashHandler, type SlashInvocation, type SlashCommandDef } from '../dist/index.js';

const noop = (): void => {};
const logger = { debug: noop, info: noop, warn: noop, error: noop, audit: noop, perf: noop, child: (): unknown => logger } as unknown as Logger;

function invocation(
  commandName: string,
  replies: string[],
  events: string[],
  options: Record<string, string | number | boolean> = {},
): SlashInvocation {
  return {
    commandName,
    userId: 'u1',
    channelId: 'c1',
    guildId: 'g1',
    option: (name) => options[name],
    defer: async () => {
      events.push('defer');
    },
    reply: async (text) => {
      events.push('reply');
      replies.push(text);
    },
  };
}

function commands(entries: [SlashCommandDef, SlashHandler][]): Map<string, { def: SlashCommandDef; handler: SlashHandler }> {
  return new Map(entries.map(([def, handler]) => [def.name, { def, handler }]));
}

test('a registered command is deferred first, then handled with its options', async () => {
  const replies: string[] = [];
  const events: string[] = [];
  const dispatch = createSlashDispatcher(
    commands([
      [
        { name: 'echo', description: 'echo', options: [{ name: 'text', description: 't', type: 'string' }] },
        async (i) => i.reply(`echo: ${String(i.option('text'))}`),
      ],
    ]),
    logger,
  );
  await dispatch(invocation('echo', replies, events, { text: 'hi' }));
  assert.deepEqual(events, ['defer', 'reply']);
  assert.deepEqual(replies, ['echo: hi']);
});

test('an unknown command gets a polite reply, not a crash', async () => {
  const replies: string[] = [];
  const dispatch = createSlashDispatcher(commands([]), logger);
  await dispatch(invocation('ghost', replies, []));
  assert.deepEqual(replies, ['That command is not available right now.']);
});

test('a throwing handler produces an apology', async () => {
  const replies: string[] = [];
  const dispatch = createSlashDispatcher(
    commands([
      [
        { name: 'boom', description: 'boom' },
        () => {
          throw new Error('kapow');
        },
      ],
    ]),
    logger,
  );
  await dispatch(invocation('boom', replies, []));
  assert.deepEqual(replies, ['Sorry — I could not process that.']);
});
