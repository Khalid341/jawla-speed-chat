export default function CategoryIcon({ name, size = 18 }) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  };
  const icons = {
    cup: (
      <>
        <path d="M7 4h10v4a5 5 0 0 1-10 0V4Z" />
        <path d="M7 5H4v2a3 3 0 0 0 3 3M17 5h3v2a3 3 0 0 1-3 3M12 13v5M8 20h8" />
      </>
    ),
    film: (
      <>
        <rect x="3" y="5" width="18" height="14" rx="2" />
        <path d="M7 5v14M17 5v14M3 9h4M3 15h4M17 9h4M17 15h4" />
      </>
    ),
    star: <path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3 6.4 20.2 7.5 14 3 9.6l6.2-.9L12 3Z" />,
    ball: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="m12 7 3.5 2.5-1.3 4.1h-4.4L8.5 9.5 12 7ZM12 3v4M5.2 9.2l3.3.3M18.8 9.2l-3.3.3M7.2 18.4l2.6-4.8M16.8 18.4l-2.6-4.8M12 21v-3.4" />
      </>
    ),
    globe: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M3 12h18M12 3c2.5 2.4 3.8 5.4 3.8 9s-1.3 6.6-3.8 9c-2.5-2.4-3.8-5.4-3.8-9S9.5 5.4 12 3Z" />
      </>
    ),
    pin: (
      <>
        <path d="M12 21s6-5.1 6-10a6 6 0 1 0-12 0c0 4.9 6 10 6 10Z" />
        <circle cx="12" cy="11" r="2.2" />
      </>
    ),
    flagi: (
      <>
        <path d="M5 21V4M5 5h12l-2 3 2 3H5" />
      </>
    ),
    moon: <path d="M20 15.2A8.5 8.5 0 0 1 8.8 4 8.5 8.5 0 1 0 20 15.2Z" />,
    book: (
      <>
        <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21.5v-16Z" />
        <path d="M4 19a2.5 2.5 0 0 1 2.5-2.5H20M8 7h8M8 11h6" />
      </>
    ),
    medal: (
      <>
        <circle cx="12" cy="14" r="5" />
        <path d="m9 3 3 6 3-6M12 9v0M12 12v4M10 14h4" />
      </>
    ),
    pad: (
      <>
        <path d="M7 8h10a4 4 0 0 1 3.7 5.5l-1 2.6a2.3 2.3 0 0 1-4.2.2L14.5 15h-5l-1 1.3a2.3 2.3 0 0 1-4.2-.2l-1-2.6A4 4 0 0 1 7 8Z" />
        <path d="M8 11v3M6.5 12.5h3M15 11.5h.01M17.5 13.5h.01" />
      </>
    ),
    palm: (
      <>
        <path d="M12 21V10M12 10c-3-4-7-2-7-2M12 10c3-4 7-2 7-2M12 10c-1-4 1-7 1-7M12 10c1-3-2-6-2-6" />
      </>
    ),
    car: (
      <>
        <path d="m4 12 2-5h12l2 5M4 12h16v5H4v-5ZM6 17v2M18 17v2" />
        <circle cx="7" cy="14.5" r="1" />
        <circle cx="17" cy="14.5" r="1" />
      </>
    ),
    racket: (
      <>
        <ellipse cx="10" cy="9" rx="5" ry="7" transform="rotate(-30 10 9)" />
        <path d="m14 14 5 5M8 8l4 4M7 11l3-3" />
      </>
    ),
    fork: (
      <>
        <path d="M7 3v7a2 2 0 0 0 4 0V3M9 12v9M17 3v18M17 3c-2 1-3 3-3 5s1 3 3 3" />
      </>
    ),
    chip: (
      <>
        <rect x="7" y="7" width="10" height="10" rx="2" />
        <path d="M9 3v4M15 3v4M9 17v4M15 17v4M3 9h4M3 15h4M17 9h4M17 15h4" />
      </>
    ),
    case: (
      <>
        <rect x="3" y="7" width="18" height="13" rx="2" />
        <path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M3 13h18" />
      </>
    ),
    default: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M8 12h8M12 8v8" />
      </>
    ),
  };
  return <svg {...common}>{icons[name] || icons.default}</svg>;
}
