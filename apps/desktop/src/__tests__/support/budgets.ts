/**
 * Time budget for the few tests that are heavy by design (thousands of rendered elements, full
 * XML trees). They take a few seconds normally and several times that on a busy machine. A
 * budget only bounds a hang; it never changes what is asserted.
 */
export const HEAVY_TEST_TIMEOUT_MS = 60_000;
