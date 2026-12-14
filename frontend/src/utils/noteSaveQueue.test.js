import assert from 'node:assert/strict';
import test from 'node:test';
import { createNoteSaveQueue } from './noteSaveQueue.js';

test('a failed content save remains dirty and can be retried', async () => {
  const statuses = [];
  let shouldFail = true;
  const queue = createNoteSaveQueue(async () => {
    if (shouldFail) return false;
    return { id: 'note-1' };
  }, (status) => statuses.push(status), 'old');

  assert.equal(await queue.enqueue('note-1', { content_json: 'new' }), false);
  shouldFail = false;
  assert.equal(await queue.enqueue('note-1', { content_json: 'new' }), true);
  assert.deepEqual(statuses, ['saving', 'error', 'saving', 'saved']);
});

test('saves for one note run sequentially so older writes finish first', async () => {
  const order = [];
  const queue = createNoteSaveQueue(async (_id, patch) => {
    order.push('start:' + patch.content_json);
    await new Promise((resolve) => setTimeout(resolve, patch.content_json === 'old' ? 20 : 0));
    order.push('end:' + patch.content_json);
    return { id: 'note-1' };
  }, () => {}, 'initial');

  const older = queue.enqueue('note-1', { content_json: 'old' });
  const newer = queue.enqueue('note-1', { content_json: 'new' });
  assert.equal(await older, true);
  assert.equal(await newer, true);
  assert.deepEqual(order, ['start:old', 'end:old', 'start:new', 'end:new']);
});
