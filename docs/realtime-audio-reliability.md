# Phase 2.4 local reliability results

The 17 scenarios passed on 22 December 2026 on Windows using Node.js 26.10.0 and Vitest 4.1.12. Run `npm run test:audio-reliability` to repeat the suite with default settings. Each scenario starts a fresh Nest application on loopback and uses synthetic audio. No sessions remained before application teardown in any scenario. No duplicate or unexpected ACKs were observed.

## Outcomes

The client counts each attempt separately. A deliberate disconnect after the server accepts a chunk leaves one missing ACK, even though the server processed it. The reconnect scenario includes the interrupted attempt and a complete replay in a new session. The retry-limit scenario ends after the initial attempt and two retries. The timeout and overflow scenarios pass only if the client stops with the expected error.

| Scenario | Clients | Peak sessions | Completed | Interrupted | Restarted | Sent | ACKs | Missing | ACK bytes | Unsent queue | Attempt error rate |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| early-stop | 1 | 1 | 1 | 0 | 0 | 79 | 79 | 0 | 948000 | 0 | 0.0% |
| early-drain | 1 | 1 | 1 | 0 | 0 | 2 | 2 | 0 | 24000 | 0 | 0.0% |
| disconnect | 2 | 2 | 1 | 1 | 0 | 7 | 6 | 1 | 71998 | 0 | 50.0% |
| reconnect | 1 | 1 | 1 | 1 | 1 | 7 | 6 | 1 | 72000 | 0 | 50.0% |
| retry-limit | 1 | 1 | 0 | 3 | 2 | 6 | 3 | 3 | 36000 | 0 | 100.0% |
| ack-timeout | 1 | 1 | 0 | 1 | 0 | 1 | 0 | 1 | 0 | 1 | 100.0% |
| queue-overflow | 1 | 1 | 0 | 1 | 0 | 1 | 0 | 1 | 0 | 1 | 100.0% |
| slow-100 | 1 | 1 | 1 | 0 | 0 | 5 | 5 | 0 | 60000 | 0 | 0.0% |
| slow-250 | 1 | 1 | 1 | 0 | 0 | 5 | 5 | 0 | 60000 | 0 | 0.0% |
| slow-500 | 1 | 1 | 1 | 0 | 0 | 5 | 5 | 0 | 60000 | 0 | 0.0% |
| slow-1000 | 1 | 1 | 1 | 0 | 0 | 5 | 5 | 0 | 60000 | 0 | 0.0% |
| slow-2000 | 1 | 1 | 1 | 0 | 0 | 5 | 5 | 0 | 60000 | 0 | 0.0% |
| concurrent-1 | 1 | 1 | 1 | 0 | 0 | 12 | 12 | 0 | 144000 | 0 | 0.0% |
| concurrent-5 | 5 | 5 | 5 | 0 | 0 | 60 | 60 | 0 | 719980 | 0 | 0.0% |
| concurrent-10 | 10 | 10 | 10 | 0 | 0 | 120 | 120 | 0 | 1439910 | 0 | 0.0% |
| concurrent-25 | 25 | 25 | 25 | 0 | 0 | 300 | 300 | 0 | 3599400 | 0 | 0.0% |
| concurrent-50 | 50 | 50 | 50 | 0 | 0 | 600 | 600 | 0 | 7197550 | 0 | 0.0% |

## Timing and resource measurements

CPU covers the process running the gateway, clients, instrumentation and Vitest worker. One logical CPU at full use equals 100%. The worker samples resident memory every 25 ms and at both endpoints. The peak is the largest sample. Latency uses acknowledged chunks only, with the nearest rank for P95. The short concurrency trials send 12 chunks per client. These measurements do not establish sustained capacity or rule out long-term memory leaks.

| Scenario | Duration | Average ACK ms | P95 ms | Max ms | Peak queue | Pauses | CPU | Start MiB | Peak MiB | End MiB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| early-stop | 20.063s | 1.50 | 2.10 | 5.33 | 1 | 0 | 2.18% | 119.8 | 127.5 | 127.5 |
| early-drain | 1.316s | 508.34 | 515.84 | 515.84 | 1 | 0 | 11.86% | 127.6 | 131.1 | 131.1 |
| disconnect | 1.271s | 2.17 | 5.15 | 5.15 | 1 | 0 | 3.70% | 131.2 | 131.9 | 131.9 |
| reconnect | 1.959s | 1.18 | 1.53 | 1.53 | 1 | 0 | 0.00% | 132.0 | 132.6 | 132.6 |
| retry-limit | 1.971s | 1.21 | 1.51 | 1.51 | 1 | 0 | 4.77% | 132.7 | 133.4 | 133.4 |
| ack-timeout | 0.630s | — | — | — | 1 | 0 | 0.00% | 133.4 | 133.6 | 133.6 |
| queue-overflow | 0.773s | — | — | — | 1 | 0 | 0.00% | 133.6 | 133.7 | 133.7 |
| slow-100 | 1.372s | 109.06 | 110.64 | 110.64 | 1 | 0 | 6.85% | 134.0 | 135.3 | 135.3 |
| slow-250 | 1.584s | 264.99 | 265.87 | 265.87 | 1 | 0 | 10.86% | 136.3 | 136.9 | 92.2 |
| slow-500 | 2.822s | 513.15 | 515.05 | 515.05 | 2 | 2 | 2.80% | 93.2 | 93.6 | 93.6 |
| slow-1000 | 5.317s | 1010.62 | 1013.24 | 1013.24 | 2 | 2 | 0.30% | 93.6 | 94.3 | 94.3 |
| slow-2000 | 10.306s | 2009.51 | 2014.78 | 2014.78 | 2 | 2 | 0.30% | 94.4 | 94.5 | 94.5 |
| concurrent-1 | 3.014s | 1.30 | 2.23 | 2.23 | 1 | 0 | 2.59% | 94.5 | 94.9 | 94.9 |
| concurrent-5 | 3.021s | 2.96 | 5.23 | 5.97 | 1 | 0 | 0.00% | 94.9 | 98.5 | 97.2 |
| concurrent-10 | 3.029s | 4.09 | 6.59 | 7.22 | 1 | 0 | 5.71% | 97.3 | 102.1 | 102.1 |
| concurrent-25 | 3.048s | 7.38 | 10.85 | 13.80 | 1 | 0 | 8.69% | 101.6 | 114.6 | 113.0 |
| concurrent-50 | 3.082s | 10.17 | 15.29 | 17.30 | 1 | 0 | 15.74% | 113.1 | 131.9 | 130.3 |

The file producer pauses when its two waiting slots fill. One further chunk may be awaiting an ACK. The overflow scenario uses one waiting slot with pausing disabled. Slow scenarios delay acknowledgements in a test interceptor. Socket send-buffer stalls are covered separately by the replay unit tests.

The five-client trial returned 0.00% CPU from the process timer. That short sample does not establish zero processing cost. CPU time and memory readings vary with scheduling and garbage collection.
