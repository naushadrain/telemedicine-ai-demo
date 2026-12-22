import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('loads history on entry and renews an expired playback link at the same position', async () => {
  vi.useFakeTimers();
  const ids = new Map();
  const nodes = [];
  function element(tag) {
    const node = {
      tag,
      isConnected: true,
      currentTime: 0,
      children: [],
      append(...children) {
        this.children.push(...children);
      },
      querySelectorAll: () => [],
      replaceChildren() {},
      setAttribute() {},
      play: vi.fn(async () => {}),
      pause: vi.fn(),
    };
    nodes.push(node);
    return node;
  }
  vi.stubGlobal('document', {
    getElementById(id) {
      if (!ids.has(id)) ids.set(id, element(id));
      return ids.get(id);
    },
    createElement: element,
  });
  vi.stubGlobal('window', { addEventListener: vi.fn() });
  let signed = 0;
  const fetch = vi.fn(async (path) => ({
    ok: true,
    json: async () =>
      path.includes('playback')
        ? {
            url: 'https://s3.wasabisys.com/synthetic/' + ++signed,
            expiresAt: new Date(Date.now() + 30000).toISOString(),
          }
        : {
            items: [
              {
                status: 'COMPLETED',
                id: 'synthetic',
                startedAt: new Date(),
                fileName: 'sample.wav',
                durationMs: 2000,
                fileSizeBytes: 96044,
              },
            ],
            total: 1,
          },
  }));
  vi.stubGlobal('fetch', fetch);
  await import('../public/audio-test/history.js');
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).toHaveBeenCalledTimes(1);
  const player = nodes.find((n) => n.tag === 'audio');
  const control = nodes.find((n) => n.textContent === 'Play');
  control.onclick();
  await vi.advanceTimersByTimeAsync(0);
  expect(player.controls).toBe(true);
  expect(signed).toBe(1);
  player.currentTime = 1.25;
  await vi.advanceTimersByTimeAsync(31000);
  player.onerror();
  await vi.advanceTimersByTimeAsync(0);
  expect(signed).toBe(2);
  expect(player.currentTime).toBe(1.25);
  expect(player.play).toHaveBeenCalledTimes(2);
  ids.get('refresh').onclick();
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).toHaveBeenCalledTimes(4);
});
