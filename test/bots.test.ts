import assert from 'node:assert/strict';
import { test } from 'node:test';
import { discoverBotTokens } from '../dist/index.js';

test('no tokens means no bots', () => {
  assert.deepEqual(discoverBotTokens({}), []);
  assert.deepEqual(discoverBotTokens({ DISCORD_TOKEN: '', OTHER: 'x' }), []);
});

test('bare DISCORD_TOKEN is the default bot', () => {
  assert.deepEqual(discoverBotTokens({ DISCORD_TOKEN: 'abc' }), [{ label: 'default', token: 'abc' }]);
});

test('named instances join the default, sorted, lowercased labels', () => {
  const bots = discoverBotTokens({
    DISCORD_TOKEN__MUSIC: 'm',
    DISCORD_TOKEN: 'a',
    DISCORD_TOKEN__DJ_TWO: 'd',
    DISCORD_TOKEN__EMPTY: '',
    UNRELATED: 'x',
  });
  assert.deepEqual(bots, [
    { label: 'default', token: 'a' },
    { label: 'dj_two', token: 'd' },
    { label: 'music', token: 'm' },
  ]);
});

test('named instances work without a default token', () => {
  assert.deepEqual(discoverBotTokens({ DISCORD_TOKEN__ONLY: 'o' }), [{ label: 'only', token: 'o' }]);
});
