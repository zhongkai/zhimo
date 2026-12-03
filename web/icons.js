"use strict";
const glyphs = {
  branch:'<circle cx="7" cy="5" r="2"/><circle cx="17" cy="6" r="2"/><circle cx="7" cy="19" r="2"/><path d="M7 7v10m0-3c6 0 10-2 10-6"/>',
  logo:'<path d="M4 20h16M8 17V9l5-5v8l-5 5Zm5-5 6-6v5l-6 6M5 14l3 3"/>',
  book:'<path d="M4 4h13a2 2 0 0 1 2 2v14H6a2 2 0 0 1-2-2V4Zm0 13h15M8 4v8l2-1 2 1V4"/>',
  library:'<path d="M3 5h4v15H3zM9 5h4v15H9zM15 6l3-1 4 14-3 1z"/>',
  search:'<circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/>', settings:'<path d="M3 6h6m4 0h8M3 12h11m4 0h3M3 18h3m4 0h11"/><circle cx="11" cy="6" r="2"/><circle cx="16" cy="12" r="2"/><circle cx="8" cy="18" r="2"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',down:'<path d="m7 10 5 5 5-5"/>',arrow:'<path d="M4 12h15m-6-6 6 6-6 6"/>',
  turn:'<path d="M4 17V8h15m-5-5 5 5-5 5"/>',check:'<path d="m4 12 5 5L20 6"/>',
  focus:'<path d="M8 4H4v4m12-4h4v4M4 16v4h4m12-4v4h-4"/>',
  edit:'<path d="m4 20 5-1L20 8l-4-4L5 15l-1 5Zm9-13 4 4"/>',
  pulse:'<path d="M2 13h4l3-8 4 14 4-10 2 4h3"/>',
  spark:'<path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z"/>',
  box:'<path d="M3 7h18v13H3zM2 4h20v3H2zM9 11h6"/>',link:'<path d="m8 14 7-7m-9 5-2 2a4 4 0 0 0 6 6l3-3m-2-10 3-3a4 4 0 0 1 6 6l-2 2"/>',
  globe:'<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',
  close:'<path d="m6 6 12 12M6 18 18 6"/>',files:'<path d="M5 3h9l5 5v13H5zM14 3v6h5"/>',
  save:'<path d="M4 4h13l3 3v13H4zM8 4v6h8V4M8 20v-6h8v6"/>',folder:'<path d="M3 7V5h7l2 2h9v13H3z"/>',history:'<path d="M3 12a9 9 0 1 0 3-7L3 8m0-5v5h5m4-2v6l4 2"/>',
  menu:'<path d="M3 6h18M3 12h18M3 18h18"/>',pen:'<path d="m3 21 4-9L17 2l5 5-10 10-9 4Zm4-9 5 5M3 21l7-7"/>',
  pin:'<path d="m8 3 8 0-1 5 3 4v2H6v-2l3-4zM12 14v7"/>',info:'<circle cx="12" cy="12" r="9"/><path d="M12 10v7m0-10v1"/>'
};
function icon(name,size=17){return '<svg class="icon" width="'+size+'" height="'+size+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+(glyphs[name]||'')+'</svg>';}
