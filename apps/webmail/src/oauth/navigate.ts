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
