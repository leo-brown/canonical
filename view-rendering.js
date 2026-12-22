/** UI work is tied to a calculated model; it never caches financial calculations. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CanonicalViewRendering = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';
  function panels(renderers) {
    const rendered = new Map();
    return (name, model) => {
      if (!model || !renderers[name] || rendered.get(name) === model) return false;
      renderers[name]();
      rendered.set(name, model);
      return true;
    };
  }
  // Chart/table drawing can change height. Observing width alone prevents that
  // drawing from scheduling itself again; one frame coalesces rapid resizing.
  function observeWidth(element, draw, env = root) {
    let width = 0,
      frame = 0;
    const observer = new env.ResizeObserver((entries) => {
      const next = Math.round(entries[0].contentRect.width);
      if (next <= 0 || next === width) return;
      width = next;
      if (!frame)
        frame = env.requestAnimationFrame(() => {
          frame = 0;
          if (element.clientWidth > 0) draw();
          else width = 0;
        });
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      if (frame) env.cancelAnimationFrame(frame);
    };
  }
  return { panels, observeWidth };
});
