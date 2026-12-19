import assert from 'node:assert/strict';
import { test } from 'node:test';
import { InferenceQueue } from '../src/engine/inference-queue';
import { InferenceEngine } from '../src/engine/inference-engine';

test('queued work runs in order and cancelled work never starts', async () => {
  const queue = new InferenceQueue();
  const unlock = await queue.acquire();
  const controller = new AbortController();
  const events: number[] = [];
  const first = queue.run(async () => { events.push(1); });
  const cancelled = queue.run(async () => { events.push(2); }, controller.signal);
  const last = queue.run(async () => { events.push(3); });
  controller.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  assert.deepEqual(events, []);
  unlock();
  await Promise.all([first, last]);
  assert.deepEqual(events, [1, 3]);
});

test('a failed job releases the queue', async () => {
  const queue = new InferenceQueue();
  const failed = queue.run(async () => { throw new Error('backend unavailable'); });
  const retry = queue.run(async () => 'result');
  await assert.rejects(failed, /backend unavailable/);
  assert.equal(await retry, 'result');
});

test('Chrome generation streams chunks and releases the session after abort', async () => {
  const globals = globalThis as Record<string, unknown>;
  const prior = globals.LanguageModel;
  let destroyed = false;
  const controller = new AbortController();
  globals.LanguageModel = {
    async availability() { return 'available'; },
    async create() {
      return {
        promptStreaming(_prompt: string, options: { signal: AbortSignal }) {
          assert.equal(options.signal, controller.signal);
          return new ReadableStream<string>({
            start(stream) {
              stream.enqueue('First ');
              stream.enqueue('second');
              options.signal.addEventListener('abort', () => stream.error(options.signal.reason));
            },
          });
        },
        destroy() { destroyed = true; },
      };
    },
  };
  try {
    const engine = new InferenceEngine();
    const generator = engine.generate('Test', { signal: controller.signal });
    assert.equal((await generator.next()).value, 'First ');
    assert.equal((await generator.next()).value, 'second');
    controller.abort();
    await assert.rejects(generator.next(), { name: 'AbortError' });
    assert.ok(destroyed);
  } finally {
    if (prior === undefined) delete globals.LanguageModel;
    else globals.LanguageModel = prior;
  }
});
