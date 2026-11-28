/** How the log page follows the log. Tests shorten the waits. */
export const logPolling = {
  /** Time between an answer and the next request, in ms. */
  intervalMs: 2000,
  /** Time before trying again after a failed request, in ms. */
  retryMs: 5000,
  /** Lines asked for when the page opens or a filter changes. */
  firstLines: 200,
  /** Lines the page keeps; older ones drop off the top. */
  keepLines: 2000,
};
