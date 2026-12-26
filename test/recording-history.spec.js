import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.resetModules();
});

it('fetches saved text only on demand and renders untrusted multilingual text literally', async () => {
  const nodes = [];
  function node(tag) {
    const item = {
      tag,
      isConnected: true,
      children: [],
      setAttribute() {},
      querySelectorAll: () => [],
      append(...items) {
        this.children.push(...items);
      },
      replaceChildren(...items) {
        this.children = items;
      },
    };
    nodes.push(item);
    return item;
  }
  const ids = new Map();
  vi.stubGlobal('document', {
    getElementById(id) {
      if (!ids.has(id)) ids.set(id, node(id));
      return ids.get(id);
    },
    createElement: node,
  });
  vi.stubGlobal('window', { addEventListener: vi.fn() });
  const writeText = vi.fn();
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const fullText = 'नमस्ते <img src=x> परीक्षण ५ mg';
  const fetch = vi.fn(async (path) => ({
    ok: true,
    json: async () =>
      path.endsWith('/transcript')
        ? {
            recordingId: 'recording',
            fullText,
            status: 'COMPLETED',
            model: 'synthetic',
            segmentCount: 1,
            wordCount: 6,
            segments: [{ text: fullText, sequenceIndex: 0 }],
          }
        : {
            total: 1,
            items: [
              {
                id: 'recording',
                fileName: 'test.wav',
                fileSizeBytes: 44,
                startedAt: new Date(),
                durationMs: 20,
                status: 'FAILED',
                transcriptAvailable: true,
                transcriptStatus: 'COMPLETED',
              },
            ],
          },
  }));
  vi.stubGlobal('fetch', fetch);
  await import('../public/audio-test/history.js');
  const view = nodes.find((n) => n.textContent === 'View transcript');
  expect(fetch.mock.calls.some(([url]) => url.endsWith('/transcript'))).toBe(
    false,
  );
  await view.onclick();
  expect(fetch.mock.calls.at(-1)[0]).toBe('/recordings/recording/transcript');
  expect(nodes.find((n) => n.tag === 'li').textContent).toBe(fullText);
  expect(nodes.every((n) => n.innerHTML === undefined)).toBe(true);
  await nodes.find((n) => n.textContent === 'Copy transcript').onclick();
  expect(writeText).toHaveBeenCalledWith(fullText);
  await view.onclick();
  expect(nodes.find((n) => n.tag === 'section').children).toEqual([]);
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
  expect(fetch.mock.calls[0][0]).toBe('/recordings?limit=1&page=1');
  expect(ids.get('page').textContent).toBe('Page 1 of 1');
  expect(ids.get('previous').disabled).toBe(true);
  expect(ids.get('next').disabled).toBe(true);
  expect(signed).toBe(0);
  const player = nodes.find((n) => n.tag === 'audio');
  const control = nodes.find((n) => n.textContent === 'Play Recording');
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
  expect(
    fetch.mock.calls.filter(([url]) => url.includes('?limit=')),
  ).toHaveLength(2);
});
