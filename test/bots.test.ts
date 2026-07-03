import assert from 'node:assert/strict';
import { test } from 'node:test';
import { discoverBotTokens, planBotChanges } from '../dist/index.js';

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

test('disabled (_OFF) keys are never picked up as bots', () => {
  const bots = discoverBotTokens({
    DISCORD_TOKEN_OFF: 'paused-default',
    DISCORD_TOKEN_OFF__MUSIC: 'paused-music',
    DISCORD_TOKEN__LIVE: 'live',
  });
  assert.deepEqual(bots, [{ label: 'live', token: 'live' }]);
});

test('reconcile plan: unchanged bots untouched, new started, removed stopped, changed token restarted', () => {
  const running = new Map([
    ['default', 'tok-a'],
    ['music', 'tok-b'],
    ['old', 'tok-c'],
  ]);
  const desired = [
    { label: 'default', token: 'tok-a' }, // unchanged
    { label: 'music', token: 'tok-b2' }, // token rotated
    { label: 'fresh', token: 'tok-d' }, // new
    // 'old' removed
  ];
  const plan = planBotChanges(running, desired);
  assert.deepEqual(plan.stop.sort(), ['music', 'old']);
  assert.deepEqual(plan.start, [
    { label: 'music', token: 'tok-b2' },
    { label: 'fresh', token: 'tok-d' },
  ]);
});

test('reconcile plan: no changes means an empty plan', () => {
  const running = new Map([['default', 't']]);
  assert.deepEqual(planBotChanges(running, [{ label: 'default', token: 't' }]), { start: [], stop: [] });
});
