const HIDE_AFTER_MS = 800;
const FADE_MS = 300;
const SCROLL_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
]);

/**
 * Marks the elements a user is scrolling, so index.css can hide native scrollbars the rest of the
 * time. Returns a function that stops.
 */
export function autoHideScrollbars(): () => void {
  const controller = new AbortController();
  const options = { capture: true, passive: true, signal: controller.signal };
  const timers = new Map<Element, number>();
  const fades = new Map<Element, Animation>();
  let lastInput = Number.NEGATIVE_INFINITY;

  const recordInput = () => {
    lastInput = performance.now();
  };

  const stopFade = (element: Element) => {
    element.removeAttribute("data-scrollbar-fading");
    fades.get(element)?.cancel();
    fades.delete(element);
  };

  const hide = (element: Element) => {
    element.removeAttribute("data-user-scrolling");
    stopFade(element);
  };

  const fadeOut = (element: Element) => {
    timers.delete(element);
    // Animations on detached elements may never finish.
    if (!element.isConnected) return hide(element);
    const from: Keyframe = { "--scrollbar-opacity": 1 };
    const to: Keyframe = { "--scrollbar-opacity": 0 };
    // Setting this where it's `auto` would swap in a wider scrollbar.
    const { scrollbarColor } = getComputedStyle(element);
    if (scrollbarColor && scrollbarColor !== "auto") {
      from.scrollbarColor = scrollbarColor;
      to.scrollbarColor = "transparent transparent";
    }
    element.setAttribute("data-scrollbar-fading", "");
    const fade = element.animate([from, to], { duration: FADE_MS, fill: "forwards" });
    fades.set(element, fade);
    fade.onfinish = () => hide(element);
  };

  window.addEventListener("wheel", recordInput, options);
  window.addEventListener("touchmove", recordInput, options);
  window.addEventListener(
    "pointermove",
    (event) => {
      if (event.buttons !== 0) recordInput();
    },
    options,
  );
  window.addEventListener(
    "keydown",
    (event) => {
      if (SCROLL_KEYS.has(event.key)) recordInput();
    },
    options,
  );
  window.addEventListener(
    "scroll",
    ({ target }) => {
      // The chat also scrolls by itself as replies stream in, which shouldn't show its scrollbar.
      if (performance.now() - lastInput > HIDE_AFTER_MS) return;
      const element = target instanceof Document ? target.documentElement : target;
      if (!(element instanceof Element)) return;
      stopFade(element);
      element.setAttribute("data-user-scrolling", "");
      window.clearTimeout(timers.get(element));
      timers.set(
        element,
        window.setTimeout(() => fadeOut(element), HIDE_AFTER_MS),
      );
    },
    options,
  );

  return () => {
    controller.abort();
    for (const timer of timers.values()) window.clearTimeout(timer);
    for (const element of new Set([...timers.keys(), ...fades.keys()])) hide(element);
    timers.clear();
  };
}
