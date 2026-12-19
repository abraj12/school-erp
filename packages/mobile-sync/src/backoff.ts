const BASE_MS = 2_000;
const CAP_MS = 300_000;

/** How long to wait before attempt number `attempt` (from 0): doubles each time up to five minutes, then spread at random. */
export function backoffMs(attempt: number, random: () => number = Math.random): number {
  const ceiling = Math.min(CAP_MS, BASE_MS * 2 ** Math.min(attempt, 20));
  return Math.floor(ceiling * random());
}
