/**
 * How long the Copy button waits for a clipboard write before it stops
 * waiting. A write need never settle: a permission prompt can be left open,
 * and an engine can hold the promise while the page is not focused. Long
 * enough to answer a prompt one was expecting; short enough that the button
 * is not taken for broken.
 */
export const COPY_WAIT_MS = 4000;
