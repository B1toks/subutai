/* The app-wide brand mark: a diamond with rotation arrows around a crown
 * (rotation = auxetic topology, crown = capture-the-king).
 *
 * It used to cycle through several candidates on click while the identity was
 * being chosen. The diamond won: the picker, the toast and the stored choice
 * are gone, and a leftover subutai_logo_variant in someone's localStorage is
 * simply never read again.
 *
 * The mark is drawn from THEME TOKENS, not the neon palette it was born in.
 * It shipped with hardcoded cyan/magenta, which read as a sticker from another
 * product on the wood, wood-light and fantasy boards. Inline SVG resolves CSS
 * custom properties normally, so every stroke below follows whatever
 * [data-theme] is active: gold-on-bronze in wood, violet in fantasy,
 * cyan/magenta in neon. */

/** Primary line (the frame), secondary (the crown), and the light core. */
const CYAN = 'var(--accent-primary)';
const MAGENTA = 'var(--accent-secondary)';
const ICE = 'var(--text-primary)';

function Crown({ size = 10, y = 0 }: { size?: number; y?: number }) {
  const s = size;
  return (
    <path
      d={`M${-s} ${y + s * 0.7} L${-s} ${y - s * 0.3} L${-s * 0.5} ${y + s * 0.15} L0 ${y - s * 0.7} L${s * 0.5} ${y + s * 0.15} L${s} ${y - s * 0.3} L${s} ${y + s * 0.7} Z`}
      fill={MAGENTA}
      stroke={MAGENTA}
      strokeWidth="1"
      strokeLinejoin="round"
    />
  );
}

/** Curved arrow used for the rotation motif. Rendered at origin pointing
 *  right; place with transform. */
function OrbitArrow({ color = MAGENTA }: { color?: string }) {
  return (
    <g stroke={color} fill="none" strokeWidth="2.4" strokeLinecap="round">
      <path d="M-7 6 A 9 9 0 0 1 7 6" />
      <path d="M7 6 L3.4 4.2 M7 6 L6.2 1.9" strokeWidth="2" />
    </g>
  );
}

/** The symbol of the design manual (page 5): a fixed square, a turned one,
 *  the crown. Paths taken from the manual, not redrawn. */
function CrownSymbol() {
  return (
    <svg className="logo-crown" viewBox="-32 -32 64 64" aria-hidden>
      <path className="logo-crown-fill" d="M-20.7-20.7h41.4v41.4h-41.4zM0-26.6L26.6 0 0 26.6-26.6 0z" />
      <path
        fillRule="evenodd"
        d="M-18.5-22H-9.1L-2.5-28.6C-1.1-30 1.1-30 2.5-28.6L9.1-22H18.5C20.4-22 22-20.4 22-18.5V-9.1L28.6-2.5C30-1.1 30 1.1 28.6 2.5L22 9.1V18.5C22 20.4 20.4 22 18.5 22H9.1L2.5 28.6C1.1 30-1.1 30-2.5 28.6L-9.1 22H-18.5C-20.4 22-22 20.4-22 18.5V9.1L-28.6 2.5C-30 1.1-30-1.1-28.6-2.5L-22-9.1V-18.5C-22-20.4-20.4-22-18.5-22ZM2.5-24.9C1.1-26.3-1.1-26.3-2.5-24.9L-24.9-2.5C-26.3-1.1-26.3 1.1-24.9 2.5L-2.5 24.9C-1.1 26.3 1.1 26.3 2.5 24.9L24.9 2.5C26.3 1.1 26.3-1.1 24.9-2.5ZM11.8 19.4H15.8C17.8 19.4 19.4 17.8 19.4 15.8V11.8ZM-19.4 11.8V15.8C-19.4 17.8-17.8 19.4-15.8 19.4H-11.8ZM-19.4-11.8L-11.8-19.4H-15.8C-17.8-19.4-19.4-17.8-19.4-15.8ZM19.4-11.8V-15.8C19.4-17.8 17.8-19.4 15.8-19.4H11.8Z"
      />
      <path d="M0-7.6L2.5.5A2 2 0 1 0 4.9 1.4L10.6-4.3 7.4 6Q7.2 6.9 6.3 6.9H-6.3Q-7.2 6.9-7.4 6L-10.6-4.3-4.9 1.4A2 2 0 1 0-2.5.5Z" />
    </svg>
  );
}

export function NeonLogo() {
  return (
    <span className="neon-logo-btn" role="img" aria-label="Subutai">
      <CrownSymbol />
      <svg className="logo-orbit" viewBox="-32 -32 64 64" aria-hidden>
        <rect x="-19" y="-19" width="38" height="38" transform="rotate(45)" fill="none" stroke={CYAN} strokeWidth="2.6" strokeLinejoin="round" />
        <circle r="13.5" fill="none" stroke={ICE} strokeWidth="1.4" strokeDasharray="5.3 3.2" opacity="0.85" />
        <g transform="translate(0 2)"><Crown size={7.5} /></g>
        <g transform="translate(20 -20) rotate(45)"><OrbitArrow /></g>
        <g transform="translate(-20 20) rotate(225)"><OrbitArrow /></g>
        <g transform="translate(-20 -20) rotate(-45)"><OrbitArrow color={CYAN} /></g>
        <g transform="translate(20 20) rotate(135)"><OrbitArrow color={CYAN} /></g>
      </svg>
    </span>
  );
}
