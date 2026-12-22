# Local microphone test

First complete [private storage and database setup](recordings.md). Start the API with `NODE_ENV=development` and `PORT=3000` in your existing local configuration.

```bash
npm run start:dev
```

Open [the microphone page](http://localhost:3000/audio-test/) in a current desktop Chrome or Edge browser. Use the page served by Nest. Opening the HTML from disk will not load the worklet. The existing server accepts direct loopback connections only. If you have a custom development limit, allow at least 12,000 decoded bytes per chunk and 16,384 bytes per message.

## Normal recording

1. Use synthetic or non-sensitive test speech. Check the consent box before each recording. Select **Start recording** and allow microphone access. The browser may remember an earlier permission choice.
2. Wait for **Recording**, a WebSocket connection and a session ID. The meter should move when you speak. Check that sent and acknowledged totals advance.
3. Select **Stop recording**. The worklet flushes its last samples, including a short final chunk. The page turns off the microphone and waits for all ACKs, the stop response and the final recording status.
4. Confirm **PASS**, equal sent and acknowledged totals, zero missing, duplicate and unexpected ACKs, and an empty queue. Confirm that the browser's microphone-in-use indicator goes away when this is the only tab using it. The permission may still show **Granted**.

| Time recording | Approximate chunks | Approximate PCM bytes |
| --- | ---: | ---: |
| 5 seconds | 20 | 240,000 |
| 30 seconds | 120 | 1,440,000 |
| 60 seconds | 240 | 2,880,000 |
| 5 minutes | 1,200 | 14,400,000 |

Test each duration separately. A full chunk is 6,000 mono samples (12,000 bytes). Manual timing and the last partial chunk can change the counts. Verify each recording with the [history, playback and restart checklist](recordings.md). For the five-minute run check that the queue stays bounded and the page remains responsive.

## Manual checks

| Check | Procedure and expected result |
| --- | --- |
| Early stop | Stop shortly after **Recording**, between chunk boundaries. The server should acknowledge the partial chunk. A run with no samples must fail. |
| Repeated starts and stops | Complete several runs. Rapidly click each button twice. Only one session should run at a time. Each run starts with zero counters and a new UUID. |
| Permission denied | Block microphone permission in the site's settings, then start. Expect **FAIL** and no session. Restore permission for subsequent tests. |
| Device loss | Unplug the active microphone where possible. An ended or muted input must fail the run and release the socket. |
| Connection interruption | Stop the local API during recording. Expect **FAIL** and no automatic restart. Restart the API and explicitly begin a fresh test. |
| Two tabs | Start a recording in each tab. Compare session IDs. Stop one and check that the other continues independently. Some devices or browsers restrict concurrent capture. |
| Cleanup | Stop normally, cancel during setup, or close the tab while recording. Check the browser's microphone indicator and the server disconnect log. No later chunks should arrive. |
| Sample continuity | Speak at a steady level while watching the meter, then verify the automated continuity tests below. The meter and server byte counts alone cannot prove sample continuity. |

### Simulate delayed ACK handling

For a controlled test in one local tab, run the following in that page's developer console before starting. It delays client ACK processing for that tab only. Reload the page to restore normal timing.

```js
const { AudioStream } = await import('/audio-test/audio-stream.js');
const acknowledge = AudioStream.prototype.acknowledge;
AudioStream.prototype.acknowledge = function (data) {
  setTimeout(() => {
    if (this.phase !== 'closed') acknowledge.call(this, data);
  }, 400);
};
```

Record for two seconds and stop. Check that pending chunks drain before **PASS**. Repeat for ten seconds. The sustained delay should fill the queue and produce **FAIL** with `QUEUE_OVERFLOW`. Live capture cannot pause without a gap. The client will never reconnect or replay a microphone session automatically.

## Implementation and automated checks

The worklet waits for a stable render clock before announcing readiness. It mixes channels, resamples from the actual AudioContext rate using a windowed-sinc filter with persistent sample history, and transfers independent little-endian PCM16 buffers. The context rate shown on the page can differ from the hardware rate. Samples are never played back. No raw audio is logged or saved.

Eight unacknowledged chunks are allowed across the worklet, message port, sender queue and one in-flight request. Only a validated ACK restores a slot. A stalled capture fails after three seconds. Connection, session start, ACK, send-buffer and stop waits are bounded to five seconds each. Flushed audio has a 15-second drain deadline. A rejected session, invalid counters, capture gap or overflow ends the run and frees resources.

```bash
npm test -- test/microphone.spec.js test/microphone-page.spec.js
npm run test:e2e -- test/realtime-transcription.e2e-spec.ts
npm run test:audio-reliability
npm run typecheck
npm run lint
npm run build
```

The unit tests feed synthetic PCM at 16, 24, 44.1, 48 and 96 kHz. They compare conversions across different callback sizes, sample counts, tone accuracy, anti-alias filtering, stereo mixing, little-endian encoding and partial flushes. Duration tests drive the sender on a simulated clock. Simulated browser tests cover permission errors, stalled capture, page closure, cancellation, disconnects and resource cleanup. The separate reliability suite exercises the existing local gateway. Physical microphone quality, hardware permissions and long-duration behavior still need verification on the device.
