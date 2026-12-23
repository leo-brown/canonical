/** Shared loan-model colours for graph lines and their toggle buttons. */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CanonicalModelColours = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  // Muted strokes remain visible on white; matching button fills stay pale.
  const palette = [
    { stroke: '#8b66b2', background: '#f0e8f8', border: '#b49bcf' },
    { stroke: '#b56b8f', background: '#fae7ef', border: '#d8a2ba' },
    { stroke: '#a6743f', background: '#fbefde', border: '#dfb88a' },
    { stroke: '#5e918b', background: '#e7f3f0', border: '#a0c6bf' },
    { stroke: '#9a884b', background: '#f5f0dd', border: '#d0c28e' },
    { stroke: '#7d829e', background: '#eceef6', border: '#b3b8cf' },
  ];

  // Keep the same model colour wherever its identifier is rendered.
  function forModel(id) {
    const key = String(id ?? '');
    let hash = 5381;
    for (let i = 0; i < key.length; i++) hash = (Math.imul(hash, 33) ^ key.charCodeAt(i)) >>> 0;
    // ID-based selection never changes when models are reordered or disabled.
    return { ...palette[hash % palette.length] };
  }
  return { forModel };
});
