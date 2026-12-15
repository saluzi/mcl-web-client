const stroke = 'fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"';

const cube = '<path d="M12 3 20 7.5v9L12 21l-8-4.5v-9L12 3Z"/><path d="m4 7.5 8 4.5 8-4.5M12 12v9" opacity=".5"/>';

const icons: Record<string, string> = {
  logo: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M12 2.6 20 7.3v9.4L12 21.4 4 16.7V7.3L12 2.6Z"/>
    <path d="m4 7.3 8 4.6 8-4.6M12 11.9v9.5"/>
  </svg>`,
  box: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M12 2.8 20 7.2v9.6L12 21.2 4 16.8V7.2L12 2.8Z"/>
    <path d="m4 7.2 8 4.4 8-4.4M12 11.6v9.6"/>
  </svg>`,
  cylinder: `<svg viewBox="0 0 24 24" ${stroke}>
    <ellipse cx="12" cy="6" rx="7" ry="3"/>
    <path d="M5 6v12c0 1.66 3.13 3 7 3s7-1.34 7-3V6"/>
  </svg>`,
  sphere: `<svg viewBox="0 0 24 24" ${stroke}>
    <circle cx="12" cy="12" r="8.2"/>
    <ellipse cx="12" cy="12" rx="3.4" ry="8.2" opacity=".55"/>
    <path d="M4.2 9.4h15.6M4.2 14.6h15.6" opacity=".55"/>
  </svg>`,
  vertex: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M12 3v4M12 17v4M3 12h4M17 12h4"/>
    <circle cx="12" cy="12" r="2.5" fill="currentColor" stroke="none"/>
  </svg>`,
  edge: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M5.8 18.2 18.2 5.8"/>
    <circle cx="5" cy="19" r="2" fill="currentColor" stroke="none"/>
    <circle cx="19" cy="5" r="2" fill="currentColor" stroke="none"/>
  </svg>`,
  wire: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M6 5.5h9.5L20 10v8.5H8.5L4 14V8.5L6 5.5Z"/>
    <circle cx="6" cy="5.5" r="1.5" fill="currentColor" stroke="none"/>
    <circle cx="20" cy="18.5" r="1.5" fill="currentColor" stroke="none"/>
  </svg>`,
  shell: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M4 16.8V7.2L12 2.8l8 4.4v9.6L12 21.2 4 16.8Z" opacity=".45"/>
    <path d="M4 16.8 12 12l8 4.8"/>
    <path d="M12 12V2.8M12 12l-8-4.8M12 12l8-4.8" opacity=".7"/>
    <path d="M4 16.8V7.2L12 2.8l8 4.4v9.6L12 21.2 4 16.8Z" fill="currentColor" stroke="none" opacity=".13"/>
  </svg>`,
  face: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M12 2.8 20 7.2v9.6L12 21.2 4 16.8V7.2L12 2.8Z" fill="none"/>
    <path d="m4 7.2 8 4.4 8-4.4M12 11.6v9.6" opacity=".45"/>
    <path d="M12 11.6 4 7.2v9.6l8 4.4V11.6Z" fill="currentColor" stroke="none" opacity=".28"/>
  </svg>`,
  body: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M12 2.8 20 7.2v9.6L12 21.2 4 16.8V7.2L12 2.8Z" fill="currentColor" fill-opacity=".22"/>
    <path d="m4 7.2 8 4.4 8-4.4M12 11.6v9.6"/>
  </svg>`,
  mixed: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M12 2.8 20 7.2v9.6L12 21.2 4 16.8V7.2L12 2.8Z"/>
    <path d="m4 7.2 8 4.4 8-4.4M12 11.6v9.6" opacity=".4"/>
    <path d="M12 11.6 4 7.2v9.6l8 4.4V11.6Z" fill="currentColor" stroke="none" opacity=".18"/>
    <path d="M12 11.6v9.6" stroke-width="2.6"/>
    <circle cx="4" cy="7.2" r="1.6" fill="currentColor" stroke="none"/>
  </svg>`,
  viewFront: `<svg viewBox="0 0 24 24" ${stroke}>
    ${cube}
    <path d="M4 7.5 12 12v9L4 16.5Z" fill="currentColor" stroke="none" opacity=".3"/>
  </svg>`,
  viewBack: `<svg viewBox="0 0 24 24" ${stroke}>
    ${cube}
    <path d="M12 12 20 7.5v9L12 21Z" fill="currentColor" stroke="none" opacity=".18"/>
    <path d="M4 7.5h16" stroke-dasharray="2 2.4"/>
  </svg>`,
  viewLeft: `<svg viewBox="0 0 24 24" ${stroke}>
    ${cube}
    <path d="M4 7.5 12 12v9L4 16.5Z" fill="currentColor" stroke="none" opacity=".14"/>
    <path d="M8.4 16.4H3.6m0 0 1.5-1.5M3.6 16.4l1.5 1.5"/>
  </svg>`,
  viewRight: `<svg viewBox="0 0 24 24" ${stroke}>
    ${cube}
    <path d="M12 12 20 7.5v9L12 21Z" fill="currentColor" stroke="none" opacity=".3"/>
    <path d="M15.6 16.4h4.8m0 0-1.5-1.5M20.4 16.4l-1.5 1.5"/>
  </svg>`,
  viewTop: `<svg viewBox="0 0 24 24" ${stroke}>
    ${cube}
    <path d="M12 3 20 7.5 12 12 4 7.5Z" fill="currentColor" stroke="none" opacity=".3"/>
  </svg>`,
  viewBottom: `<svg viewBox="0 0 24 24" ${stroke}>
    ${cube}
    <path d="M4 16.8 12 21.2 20 16.8" stroke-dasharray="2 2.2"/>
    <path d="M12 12.8v5.4m0 0-1.4-1.4M12 18.2l1.4-1.4"/>
  </svg>`,
  renderSolid: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M12 3 20 7.5v9L12 21l-8-4.5v-9L12 3Z" fill="currentColor" fill-opacity=".24"/>
    <path d="m4 7.5 8 4.5 8-4.5M12 12v9"/>
  </svg>`,
  renderWire: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M12 3 20 7.5v9L12 21l-8-4.5v-9L12 3Z"/>
    <path d="m4 7.5 8 4.5 8-4.5M12 12v9" opacity=".8"/>
  </svg>`,
  renderFacets: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M12 3 20 7.5v9L12 21l-8-4.5v-9L12 3Z"/>
    <path d="m4 7.5 8 4.5 8-4.5M12 12v9" opacity=".5"/>
    <path d="M4 16.5 12 12M20 16.5 12 12M4 7.5h16M12 3v18" opacity=".55" stroke-width="1.2"/>
  </svg>`,
  sun: `<svg viewBox="0 0 24 24" ${stroke}>
    <circle cx="12" cy="12" r="4"/>
    <path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.2 5.2l1.4 1.4M17.4 17.4l1.4 1.4M18.8 5.2l-1.4 1.4M6.6 17.4l-1.4 1.4"/>
  </svg>`,
  moon: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M20 14.5A8.2 8.2 0 0 1 9.5 4 8.2 8.2 0 1 0 20 14.5Z"/>
  </svg>`,
  monitor: `<svg viewBox="0 0 24 24" ${stroke}>
    <rect x="3" y="4" width="18" height="12.5" rx="2"/>
    <path d="M9 20.5h6M12 16.5v4"/>
  </svg>`,
  viewCube: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M12 2.8 20 7.2v9.6L12 21.2 4 16.8V7.2L12 2.8Z"/>
    <path d="m4 7.2 8 4.4 8-4.4M12 11.6v9.6" opacity=".45"/>
    <path d="M12 11.6 20 7.2v9.6L12 21.2V11.6Z" fill="currentColor" stroke="none" opacity=".22"/>
  </svg>`,
  clip: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M12 2.8 20 7.2v9.6L12 21.2 4 16.8V7.2L12 2.8Z" opacity=".85"/>
    <path d="M4 15.4 20 8.6" stroke-width="2"/>
    <path d="M4 8.6 20 15.4" opacity=".22"/>
  </svg>`,
  palette: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M12 3a9 9 0 1 0 0 18h1.4a2.6 2.6 0 0 0 1.9-4.4 2.6 2.6 0 0 1 1.9-4.4H19A2.9 2.9 0 0 0 21 9.3 6.9 6.9 0 0 0 12 3Z"/>
    <circle cx="7.8" cy="10" r="1.1" fill="currentColor" stroke="none"/>
    <circle cx="11" cy="7" r="1.1" fill="currentColor" stroke="none"/>
    <circle cx="15" cy="8.5" r="1.1" fill="currentColor" stroke="none"/>
  </svg>`,
  globe: `<svg viewBox="0 0 24 24" ${stroke}>
    <circle cx="12" cy="12" r="8.6"/>
    <path d="M3.4 12h17.2M12 3.4c2.4 2.3 3.6 5.2 3.6 8.6s-1.2 6.3-3.6 8.6c-2.4-2.3-3.6-5.2-3.6-8.6S9.6 5.7 12 3.4Z"/>
  </svg>`,
  fit: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>
  </svg>`,
  zoomWindow: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M3.5 8V5.5a2 2 0 0 1 2-2H8M16 3.5h2.5a2 2 0 0 1 2 2V8M20.5 16v2.5a2 2 0 0 1-2 2H16M8 20.5H5.5a2 2 0 0 1-2-2V16"/>
    <circle cx="11" cy="11" r="3.2"/>
    <path d="m13.5 13.5 3.4 3.4" stroke-width="2.2"/>
  </svg>`,
  rotateLeft: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M4.6 12a7.4 7.4 0 1 0 2.2-5.2"/>
    <path d="M4.3 5.1v4.5h4.5"/>
  </svg>`,
  rotateRight: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M19.4 12a7.4 7.4 0 1 1-2.2-5.2"/>
    <path d="M19.7 5.1v4.5h-4.5"/>
  </svg>`,
  grid: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M3 8.5h18M3 15.5h18M8.5 3v18M15.5 3v18"/>
    <path d="M3 3.5h18v17H3Z" opacity=".45"/>
  </svg>`,
  iso: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M12 3.2 19.5 7.4v8.9L12 20.6 4.5 16.3V7.4L12 3.2Z"/>
    <path d="m4.5 7.4 7.5 4.3 7.5-4.3M12 11.7v8.9" opacity=".55"/>
  </svg>`,
  trash: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M4.5 7h15M9.5 7V4.8h5V7M6.5 7l.8 12.2h9.4L17.5 7M10 10.5v5.5M14 10.5v5.5"/>
  </svg>`,
  cursor: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="m5 3.5 6.8 16 2.4-6.8 6.8-2.4L5 3.5Z"/>
  </svg>`,
  cubeOpen: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M12 3 20 7.5v9L12 21l-8-4.5v-9L12 3Z" stroke-dasharray="2.6 3"/>
    <path d="M12 8.2v6.2M8.9 11.3h6.2"/>
  </svg>`,
  folder: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M3.5 7.5h6l2 2.2h9v8.8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V7.5Z"/>
    <path d="M3.5 9.7h17" opacity=".45"/>
  </svg>`,
  folderOpen: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M3.5 7.5h6l2 2.2h9v3.1H3.5V7.5Z"/>
    <path d="M4.8 12.8h16.1l-1.7 6.1a2 2 0 0 1-1.9 1.4H5.5a2 2 0 0 1-2-2v-5.5Z"/>
  </svg>`,
  script: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M6 3.5h8l4 4v13H6v-17Z"/>
    <path d="M14 3.5v4h4" opacity=".55"/>
    <path d="m9.2 12.3-2 2 2 2M14.8 12.3l2 2-2 2M13 11l-2 6" opacity=".85"/>
  </svg>`,
  pm: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M9.2 4H8a2 2 0 0 0-2 2v3.2a2.2 2.2 0 0 1-2.2 2.2 2.2 2.2 0 0 1 2.2 2.2V17a2 2 0 0 0 2 2h1.2"/>
    <path d="M14.8 4H16a2 2 0 0 1 2 2v3.2a2.2 2.2 0 0 0 2.2 2.2 2.2 2.2 0 0 0-2.2 2.2V17a2 2 0 0 1-2 2h-1.2"/>
    <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none"/>
  </svg>`,
  sketch: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M3.5 18.5 9 17l9.4-9.4a2 2 0 0 0-2.8-2.8L6.2 14.2l-.7 3.2 1.6 1.1Z" opacity=".95"/>
    <path d="M6 14h.01M14.6 4.2l3 3" opacity=".6"/>
    <path d="M3.5 21h17" opacity=".45"/>
  </svg>`,
  sketchPoint: `<svg viewBox="0 0 24 24" ${stroke}>
    <circle cx="12" cy="12" r="3" fill="currentColor" stroke="none"/>
    <path d="M12 3v4M12 17v4M3 12h4M17 12h4" opacity=".6"/>
  </svg>`,
  sketchLine: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M4 19 20 5"/>
    <circle cx="4" cy="19" r="2" fill="currentColor" stroke="none"/>
    <circle cx="20" cy="5" r="2" fill="currentColor" stroke="none"/>
  </svg>`,
  sketchPolyline: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="m4 18 5-9 5 5 6-10"/>
    <circle cx="4" cy="18" r="1.8" fill="currentColor" stroke="none"/>
    <circle cx="9" cy="9" r="1.8" fill="currentColor" stroke="none"/>
    <circle cx="14" cy="14" r="1.8" fill="currentColor" stroke="none"/>
    <circle cx="20" cy="4" r="1.8" fill="currentColor" stroke="none"/>
  </svg>`,
  sketchRect: `<svg viewBox="0 0 24 24" ${stroke}>
    <rect x="4" y="6" width="16" height="12" rx="1.4"/>
    <circle cx="4" cy="6" r="1.6" fill="currentColor" stroke="none"/>
    <circle cx="20" cy="18" r="1.6" fill="currentColor" stroke="none"/>
  </svg>`,
  sketchCircle: `<svg viewBox="0 0 24 24" ${stroke}>
    <circle cx="12" cy="12" r="8"/>
    <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/>
    <path d="M12 12h8" opacity=".5"/>
  </svg>`,
  sketchArc: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M4 17a9 9 0 0 1 15.3-6.4"/>
    <circle cx="4" cy="17" r="1.6" fill="currentColor" stroke="none"/>
    <circle cx="19.3" cy="10.6" r="1.6" fill="currentColor" stroke="none"/>
  </svg>`,
  sketchPolygon: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="m12 3 7.8 5.7-3 9.3H7.2l-3-9.3L12 3Z"/>
    <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/>
  </svg>`,
  sketchCircle3: `<svg viewBox="0 0 24 24" ${stroke}>
    <circle cx="12" cy="12" r="7.2" opacity=".8"/>
    <circle cx="12" cy="4.8" r="1.8" fill="currentColor" stroke="none"/>
    <circle cx="6.2" cy="17.2" r="1.8" fill="currentColor" stroke="none"/>
    <circle cx="17.8" cy="17.2" r="1.8" fill="currentColor" stroke="none"/>
  </svg>`,
  sketchEllipse: `<svg viewBox="0 0 24 24" ${stroke}>
    <ellipse cx="12" cy="12" rx="8.2" ry="5.2"/>
    <path d="M3.8 12h16.4M12 6.8v10.4" opacity=".35"/>
    <circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none"/>
  </svg>`,
  sketchEllipseArc: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M3.8 12a8.2 5.2 0 0 1 16.4 0"/>
    <circle cx="3.8" cy="12" r="1.6" fill="currentColor" stroke="none"/>
    <circle cx="20.2" cy="12" r="1.6" fill="currentColor" stroke="none"/>
    <path d="M7 18.5h10" opacity=".35"/>
  </svg>`,
  sketchFillet: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M4 20V9a5 5 0 0 1 5-5h11" opacity=".75"/>
    <path d="M14 20a10 10 0 0 0-4-8 10 10 0 0 0-6-3" stroke-dasharray="3 2.5"/>
  </svg>`,
  sketchChamfer: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M4 20V11l7-7h9" opacity=".75"/>
    <path d="M11 20h9M4 11v9" opacity=".35"/>
  </svg>`,
  sketchConstraint: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M4 7h16M4 17h16M8 7v10M16 7v10"/>
    <path d="M12 4v3M12 17v3" opacity=".55"/>
  </svg>`,
  sketchConstruction: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M4 19 20 5" stroke-dasharray="3 3"/>
    <path d="M4 5h4M16 19h4" opacity=".65"/>
  </svg>`,
  sketchArrayRect: `<svg viewBox="0 0 24 24" ${stroke}>
    <rect x="3.5" y="3.5" width="6" height="6" rx="1"/>
    <rect x="14.5" y="3.5" width="6" height="6" rx="1" opacity=".55"/>
    <rect x="3.5" y="14.5" width="6" height="6" rx="1" opacity=".55"/>
    <rect x="14.5" y="14.5" width="6" height="6" rx="1" opacity=".35"/>
  </svg>`,
  sketchArrayCircle: `<svg viewBox="0 0 24 24" ${stroke}>
    <circle cx="12" cy="12" r="2.2"/>
    <circle cx="12" cy="4" r="1.7"/>
    <circle cx="19" cy="8" r="1.7"/>
    <circle cx="19" cy="16" r="1.7"/>
    <circle cx="12" cy="20" r="1.7"/>
    <circle cx="5" cy="16" r="1.7"/>
    <circle cx="5" cy="8" r="1.7"/>
  </svg>`,
  sketchTrim: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M4 18 11 6M13 18 20 6" opacity=".7"/>
    <circle cx="7.2" cy="13.2" r="2.4"/>
    <circle cx="16.8" cy="13.2" r="2.4"/>
    <path d="M9.2 14.8 14.8 20M14.8 14.8 9.2 20" opacity=".75"/>
  </svg>`,
  sketchExtend: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M3 17h9"/>
    <path d="M12 17h8" stroke-dasharray="2.5 2.5"/>
    <path d="m17 14 3 3-3 3"/>
    <path d="M3 10h18" opacity=".35"/>
  </svg>`,
  plus: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M12 5v14M5 12h14"/>
  </svg>`,
  minus: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M5 12h14"/>
  </svg>`,
  search: `<svg viewBox="0 0 24 24" ${stroke}>
    <circle cx="11" cy="11" r="6.2"/>
    <path d="m15.6 15.6 4.4 4.4"/>
  </svg>`,
  edit: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M4 20h4.2L19 9.2 14.8 5 4 15.8V20Z"/>
    <path d="m13.4 6.4 4.2 4.2" opacity=".55"/>
  </svg>`,
  eye: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M2.8 12s3.3-5.6 9.2-5.6 9.2 5.6 9.2 5.6-3.3 5.6-9.2 5.6S2.8 12 2.8 12Z"/>
    <circle cx="12" cy="12" r="2.7"/>
  </svg>`,
  eyeOff: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M4.2 5.2 19.8 20.8"/>
    <path d="M8.6 7.1A9.7 9.7 0 0 1 12 6.4c5.9 0 9.2 5.6 9.2 5.6a16.3 16.3 0 0 1-3.2 3.8M6.2 8.6C4.1 10.3 2.8 12 2.8 12s3.3 5.6 9.2 5.6c1.3 0 2.5-.3 3.6-.7" opacity=".9"/>
    <path d="M9.9 10.2a3 3 0 0 0 4.1 4.1" opacity=".65"/>
  </svg>`,
  close: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="m6 6 12 12M18 6 6 18"/>
  </svg>`,
  chevron: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="m9 5 7 7-7 7"/>
  </svg>`,
  chevronDown: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="m5 9 7 7 7-7"/>
  </svg>`,
  file: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M6 3.5h8l4 4v13H6v-17Z"/>
    <path d="M14 3.5v4h4" opacity=".55"/>
    <path d="M9 12.5h6M9 16h4" opacity=".7"/>
  </svg>`,
  upload: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M4 16.5v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>
    <path d="M12 15.5V3.8M7.8 8l4.2-4.2L16.2 8"/>
  </svg>`,
  download: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M4 16.5v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>
    <path d="M12 3.8v11.7M7.8 11.3l4.2 4.2 4.2-4.2"/>
  </svg>`,
  play: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M8 5.2v13.6L19 12 8 5.2Z" fill="currentColor" fill-opacity=".16"/>
  </svg>`,
  layers: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="m12 3 9 5-9 5-9-5 9-5Z"/>
    <path d="m3 12 9 5 9-5M3 16l9 5 9-5" opacity=".55"/>
  </svg>`,
  broom: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="m14.5 4.5 5 5M12.3 6.7l5 5-5.8 5.8-5-5 5.8-5.8Z"/>
    <path d="M6.5 12.5 3 21l8.5-3.5" opacity=".6"/>
  </svg>`,
  undo: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M4.5 10.5h9.8a5.2 5.2 0 0 1 0 10.4H9.6"/>
    <path d="m8.6 6.2-4.3 4.3 4.3 4.3"/>
  </svg>`,
  redo: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M19.5 10.5H9.7a5.2 5.2 0 0 0 0 10.4h4.7"/>
    <path d="m15.4 6.2 4.3 4.3-4.3 4.3"/>
  </svg>`,
  copy: `<svg viewBox="0 0 24 24" ${stroke}>
    <rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2"/>
    <path d="M15.5 8.5V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7.5a2 2 0 0 0 2 2h2.5" opacity=".65"/>
  </svg>`,
  mirror: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M10 4 4 20h6V4Z" fill="currentColor" fill-opacity=".16"/>
    <path d="M14 4v16h6L14 4Z" fill="currentColor" fill-opacity=".3"/>
    <path d="M12 3v18" stroke-dasharray="2 2.2"/>
  </svg>`,
  cut: `<svg viewBox="0 0 24 24" ${stroke}>
    <circle cx="6.5" cy="17.5" r="2.7"/>
    <circle cx="17.5" cy="17.5" r="2.7"/>
    <path d="m8.5 15.5 9-12M15.5 15.5l-9-12"/>
  </svg>`,
  clipboard: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M8 5.5H6.5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-12a2 2 0 0 0-2-2H16"/>
    <rect x="8" y="3.5" width="8" height="4" rx="1.4"/>
    <path d="M8.5 12h7M8.5 15.5h5" opacity=".7"/>
  </svg>`,
  flask: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M9.5 4h5"/>
    <path d="M10.5 4v5.2L5.9 17a2.3 2.3 0 0 0 1.9 3.5h8.4a2.3 2.3 0 0 0 1.9-3.5l-4.6-7.8V4"/>
    <path d="M8.2 14.2h7.6"/>
  </svg>`,
  log: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M5 5.5h14M5 10h14M5 14.5h14M5 19h9"/>
    <circle cx="3" cy="5.5" r=".7" fill="currentColor" stroke="none"/>
    <circle cx="3" cy="10" r=".7" fill="currentColor" stroke="none"/>
    <circle cx="3" cy="14.5" r=".7" fill="currentColor" stroke="none"/>
  </svg>`,
  logDebug: `<svg viewBox="0 0 24 24" ${stroke}>
    <circle cx="12" cy="12" r="8" stroke-dasharray="2 3"/>
    <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/>
  </svg>`,
  logInfo: `<svg viewBox="0 0 24 24" ${stroke}>
    <circle cx="12" cy="12" r="8"/>
    <path d="M12 11v5"/>
    <circle cx="12" cy="8" r=".9" fill="currentColor" stroke="none"/>
  </svg>`,
  logWarn: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M12 4 21 19H3L12 4Z"/>
    <path d="M12 9.5v4.5"/>
    <circle cx="12" cy="16.8" r=".9" fill="currentColor" stroke="none"/>
  </svg>`,
  logError: `<svg viewBox="0 0 24 24" ${stroke}>
    <circle cx="12" cy="12" r="8"/>
    <path d="m9 9 6 6M15 9l-6 6"/>
  </svg>`,
  spark: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M12 3.2 13.7 9l5.8 1.7-5.8 1.7L12 18.2l-1.7-5.8L4.5 10.7 10.3 9 12 3.2Z"/>
    <path d="M18.6 3.4v3M17.1 4.9h3M5.4 16.6v2.6M4.1 17.9h2.6" opacity=".6"/>
  </svg>`,
  gear: `<svg viewBox="0 0 24 24" ${stroke}>
    <circle cx="12" cy="12" r="3.2"/>
    <path d="M12 3.4v2.1M12 18.5v2.1M4.9 12H3M21 12h-1.9M6.9 6.9 5.4 5.4M18.6 18.6l-1.5-1.5M17.1 6.9l1.5-1.5M5.4 18.6l1.5-1.5"/>
    <circle cx="12" cy="12" r="7.4" opacity=".35"/>
  </svg>`,
  send: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M4.5 11.6 19.6 4.4l-4 15.2-4-5.4-7.1-2.6Z"/>
    <path d="m11.6 14.2 4.2-4.4" opacity=".55"/>
  </svg>`,
  stop: `<svg viewBox="0 0 24 24" ${stroke}>
    <rect x="7" y="7" width="10" height="10" rx="1.8" fill="currentColor" stroke="none"/>
  </svg>`,
  refresh: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M19.2 12a7.2 7.2 0 1 1-2.1-5.1"/>
    <path d="M19.6 4.2v4.4H15.2"/>
  </svg>`,
  check: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="m5.2 12.4 4.3 4.3 9.3-9.3"/>
  </svg>`,
  alert: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M12 4.2 21 19.6H3L12 4.2Z"/>
    <path d="M12 9.6v4.2M12 16.6v.2"/>
  </svg>`,
  user: `<svg viewBox="0 0 24 24" ${stroke}>
    <circle cx="12" cy="8" r="3.4"/>
    <path d="M5.2 20c.7-3.6 3.2-5.4 6.8-5.4s6.1 1.8 6.8 5.4"/>
  </svg>`,
  save: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M5.2 4.2h11.2l2.4 2.4v13.2H5.2V4.2Z"/>
    <path d="M8.2 4.2v5.2h7.2V4.2M8.2 19.8v-6.2h7.6v6.2"/>
  </svg>`,
  logout: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M14.5 5.5h3.3c.8 0 1.4.6 1.4 1.4v10.2c0 .8-.6 1.4-1.4 1.4h-3.3"/>
    <path d="M10.4 8.2 6.6 12l3.8 3.8"/>
    <path d="M6.8 12h8.4"/>
  </svg>`,
  renderNoEdges: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M12 3 20 7.5v9L12 21l-8-4.5v-9L12 3Z" fill="currentColor" fill-opacity=".28"/>
    <path d="m4 7.5 8 4.5 8-4.5M12 12v9" opacity=".35"/>
  </svg>`,
  snapshotScreen: `<svg viewBox="0 0 24 24" ${stroke}>
    <rect x="3.2" y="4.4" width="17.6" height="13" rx="2"/>
    <path d="M8.4 20.4h7.2M12 17.4v3"/>
    <circle cx="12" cy="10.9" r="3.1"/>
    <path d="M12 9.4v3M10.5 10.9h3" opacity=".6"/>
  </svg>`,
  snapshotViews: `<svg viewBox="0 0 24 24" ${stroke}>
    <rect x="3.2" y="3.2" width="7.4" height="7.4" rx="1.4"/>
    <rect x="13.4" y="3.2" width="7.4" height="7.4" rx="1.4"/>
    <rect x="3.2" y="13.4" width="7.4" height="7.4" rx="1.4"/>
    <rect x="13.4" y="13.4" width="7.4" height="7.4" rx="1.4"/>
    <path d="m5.2 8.2 1.7-1.7 1.7 1.7M15.4 8.2l1.7-1.7 1.7 1.7" opacity=".7"/>
  </svg>`,
  image: `<svg viewBox="0 0 24 24" ${stroke}>
    <rect x="3.4" y="4.6" width="17.2" height="14.8" rx="2"/>
    <circle cx="8.4" cy="9.3" r="1.6"/>
    <path d="m4.4 17.4 4.7-4.4 3.4 3.1 3.1-2.9 4.2 4.2"/>
  </svg>`,
  drawing: `<svg viewBox="0 0 24 24" ${stroke}>
    <rect x="3.4" y="3.4" width="17.2" height="17.2" rx="1.6"/>
    <path d="M7 7h4v4H7zM13 7h4v4h-4zM7 13h4v4H7z" opacity=".75"/>
    <path d="M13 13h4M13 17h4M15 13v4" opacity=".45"/>
  </svg>`,
  modelRef: `<svg viewBox="0 0 24 24" ${stroke}>
    <path d="M10 3.6 16.6 7.3v7.2L10 18.2 3.4 14.5V7.3L10 3.6Z"/>
    <path d="m3.4 7.3 6.6 3.7 6.6-3.7M10 11v7.2" opacity=".55"/>
    <path d="M15.2 17.2h3.2a2 2 0 0 0 2-2v-2.4M18 20.4l2.4-3.2-2.4-3.2" opacity=".9"/>
  </svg>`,
};

export const icon = (name: string): string => icons[name] ?? icons.cursor;

export function hydrateIcons(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>('[data-icon]').forEach((element) => {
    const name = element.dataset.icon;
    if (name) element.innerHTML = icon(name);
  });
}