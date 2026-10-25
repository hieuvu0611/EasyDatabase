/** Browser typing aids that get in the way when entering SQL, identifiers, paths and keys. */
export const NO_ASSIST_ATTRS = {
  autocomplete: "off",
  autocorrect: "off",
  autocapitalize: "off",
  spellcheck: "false",
} as const;

const FIELD_SELECTOR = "input, textarea";

function applyTo(el: Element) {
  for (const [name, value] of Object.entries(NO_ASSIST_ATTRS)) {
    if (el.getAttribute(name) !== value) el.setAttribute(name, value);
  }
}

function applyWithin(node: Node) {
  if (!(node instanceof Element)) return;
  if (node.matches(FIELD_SELECTOR)) applyTo(node);
  node.querySelectorAll(FIELD_SELECTOR).forEach(applyTo);
}

/**
 * Turn off autofill suggestions, autocorrect, auto-capitalize and spellcheck on every
 * input/textarea under `root`, including ones rendered later. Returns a stop function.
 */
export function disableInputAssist(root: HTMLElement = document.body) {
  applyWithin(root);
  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) m.addedNodes.forEach(applyWithin);
  });
  observer.observe(root, { childList: true, subtree: true });
  return () => observer.disconnect();
}
