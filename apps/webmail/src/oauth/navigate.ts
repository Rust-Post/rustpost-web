type Navigate = (url: string) => void;

let navigate: Navigate = (url) => window.location.assign(url);

/** Leaves the webmail for `url` (the client's redirect URI). */
export function navigateTo(url: string): void {
  navigate(url);
}

/** Tests observe navigations instead of leaving the page. Returns a function that restores the real one. */
export function setNavigate(replacement: Navigate): () => void {
  const previous = navigate;
  navigate = replacement;
  return () => {
    navigate = previous;
  };
}

/**
 * How long the consent page waits, after sending the browser back to the app,
 * before it treats the page still being there as a sign that the handoff may
 * have failed (an app scheme with no handler, a blocked navigation). A
 * navigation attempt is not proof that the app received anything.
 */
export const STILL_HERE_MS = 4000;
