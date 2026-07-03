import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ModuleContext } from '@properos/sdk';
import { chunk, createMessageHandler, type IncomingMessage } from '../dist/index.js';

function fakeCtx(ai: (text: string) => Promise<string>): {
  ctx: ModuleContext;
  emitted: { name: string; payload: unknown }[];
} {
  const emitted: { name: string; payload: unknown }[] = [];
  const noop = (): void => {};
  const logger = { debug: noop, info: noop, warn: noop, error: noop, audit: noop, perf: noop, child: (): unknown => logger };
  const ctx = {
    logger,
    events: {
      emit: async (name: string, payload: unknown) => {
        emitted.push({ name, payload });
        return { name, payload, cancelled: false, cancel: noop };
      },
    },
    ai: {
      handle: async (request: { text: string }) => ({ text: await ai(request.text), provider: 'fake' }),
    },
  };
  return { ctx: ctx as unknown as ModuleContext, emitted };
}

function message(replies: string[], overrides: Partial<IncomingMessage> = {}): IncomingMessage {
  return {
    authorId: 'u1',
    authorIsBot: false,
    content: 'hi there',
    channelId: 'c1',
    guildId: 'g1',
    isDM: false,
    mentionsBot: false,
    reply: async (text: string) => {
      replies.push(text);
    },
    ...overrides,
  };
}

test('chunk splits at the Discord limit', () => {
  assert.deepEqual(chunk(''), ['']);
  assert.deepEqual(chunk('abc'), ['abc']);
  assert.equal(chunk('x'.repeat(4001)).length, 3);
  assert.equal(chunk('x'.repeat(4000)).length, 2);
});

test('bot messages are ignored entirely', async () => {
  const { ctx, emitted } = fakeCtx(async () => 'nope');
  const replies: string[] = [];
  await createMessageHandler(ctx)(message(replies, { authorIsBot: true }));
  assert.equal(emitted.length, 0);
  assert.equal(replies.length, 0);
});

test('guild chatter emits a platform event but gets no reply', async () => {
  const { ctx, emitted } = fakeCtx(async () => 'nope');
  const replies: string[] = [];
  await createMessageHandler(ctx)(message(replies));
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0]?.name, 'platform.message.received');
  assert.deepEqual(emitted[0]?.payload, {
    platform: 'discord',
    userId: 'u1',
    channelId: 'c1',
    guildId: 'g1',
    text: 'hi there',
  });
  assert.equal(replies.length, 0);
});

test('mentions are routed and answered, with the mention stripped', async () => {
  let asked = '';
  const { ctx } = fakeCtx(async (text) => {
    asked = text;
    return 'answer!';
  });
  const replies: string[] = [];
  await createMessageHandler(ctx)(message(replies, { content: '<@123> what is up', mentionsBot: true }));
  assert.equal(asked, 'what is up');
  assert.deepEqual(replies, ['answer!']);
});

test('DMs are answered without a mention; mention-only messages are not', async () => {
  const { ctx } = fakeCtx(async () => 'dm answer');
  const replies: string[] = [];
  const handle = createMessageHandler(ctx);
  await handle(message(replies, { guildId: undefined, isDM: true }));
  assert.deepEqual(replies, ['dm answer']);
  await handle(message(replies, { content: '<@123>', mentionsBot: true }));
  assert.deepEqual(replies, ['dm answer']); // unchanged
});

test('long responses are chunked into multiple replies', async () => {
  const { ctx } = fakeCtx(async () => 'y'.repeat(4500));
  const replies: string[] = [];
  await createMessageHandler(ctx)(message(replies, { isDM: true, guildId: undefined }));
  assert.equal(replies.length, 3);
  assert.equal(replies.join('').length, 4500);
});

test('router failures produce an apology, not a crash', async () => {
  const { ctx } = fakeCtx(async () => {
    throw new Error('no provider');
  });
  const replies: string[] = [];
  await createMessageHandler(ctx)(message(replies, { isDM: true, guildId: undefined }));
  assert.deepEqual(replies, ['Sorry — I could not process that.']);
});
