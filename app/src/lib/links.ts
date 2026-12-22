/** Runs in every preview: a link to another site, once clicked, is passed to the CruzCode window, which asks before
 *  opening it (PreviewLinks in Ask.tsx). The same text is in engine/appbuild.ts for pages the engine serves. */
export const LINKS = `addEventListener('click',function(e){var a=e.isTrusted&&!e.defaultPrevented&&parent!==window&&e.target.closest&&e.target.closest('a[href]');if(a&&/^(https?|mailto):/.test(a.href)&&a.protocol+a.host!==location.protocol+location.host){e.preventDefault();parent.postMessage({cruzOpen:a.href},'*')}});`;
