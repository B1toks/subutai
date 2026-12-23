/**
 * The endgame cut of the Crown theme. Same contract as the pixel scene
 * (EndgameScene picks one by theme), built from the design manual's own
 * artwork, in the manual's units:
 *
 *   victory  the king flies off its square and becomes the crown of the
 *            symbol: two equal squares come in and one turns 45 degrees. The
 *            last frame is the negative symbol with the yellow crown (page 2)
 *   defeat   "Turned block" (page 9): the block turns 28 degrees, yellow
 *            shows where it was, and the king slides off
 *   draw     "Angles" (page 9): the block with both kings makes its full
 *            quarter turn and everything is where it was
 *
 * CSS does the motion, on transform and opacity. The end is a timer, so a
 * stalled animation can not leave the overlay up. Click, Enter, Space or
 * Escape skips. Reduced motion never gets here (useEndgame opts out).
 */
import { useEffect, useRef } from 'react';
import type { CSSProperties } from 'react';
import type { EndgameKind, KingOrigin } from './EndgameScene';
import './CrownEndgame.css';

const LENGTH_MS: Record<EndgameKind, number> = { victory: 4400, defeat: 4800, draw: 4000 };
const WORD: Record<EndgameKind, string> = { victory: 'Victory', defeat: 'Defeat', draw: 'Draw' };

/** The crown of the logo files (symbol 07 to 09), 240 units wide; the
 *  symbol's centre is at 750, 750. */
const CROWN =
  'M750.00 663.75L778.75 755.50A22.5 22.5 0 1 0 806.00 765.50L870.00 701.00L834.50 818.00Q831.25 828.00 821.25 828.00L678.75 828.00Q668.75 828.00 665.50 818.00L630.00 701.00L694.00 765.50A22.5 22.5 0 1 0 721.25 755.50Z';
const CROWN_W = 240;
/** On a square the manual's crown takes 0.62 of the width; tiles are 250. */
const CROWN_ON_TILE = (0.62 * 250) / CROWN_W;
/** The king on the board, as a share of its square. */
const KING_ON_BOARD = 0.66;
/** One unit of the artwork, as a share of the viewport: whichever side is
 *  tighter decides, so a phone gets the symbol at two thirds of its width. */
const UNIT_W = 0.00102;
const UNIT_H = 0.00078;
/** The stage's centre, as a share of the viewport height. */
const STAGE_Y = 0.42;

interface Props {
  kind: EndgameKind;
  king: KingOrigin | null;
  prelude: number;
  onDone: () => void;
}

/** `cy`: 750 sits it as in the symbol, 746 centres the crown itself. */
const Crown = ({ className, cy = 746 }: { className: string; cy?: number }) => (
  <path className={className} d={CROWN} transform={`translate(-750 -${cy})`} />
);

/** Four squares of the board, light in the top left, with a hairline. */
const Block = () => (
  <>
    <rect className="ce-paper" x="-257" y="-257" width="514" height="514" rx="7" />
    <rect className="ce-ink" x="-250" y="-250" width="500" height="500" />
    <path className="ce-paper" d="M-246-246H0V0H-246ZM0 0H246V246H0Z" />
  </>
);

/** The transform that puts the king back on its own square of the board. */
function flightFrom(king: KingOrigin | null, unit: number): Record<string, string> {
  if (!king) return { '--from-x': '0px', '--from-y': '0px', '--from-s': '0.4' };
  return {
    '--from-x': `${(king.x - window.innerWidth / 2) / unit}px`,
    '--from-y': `${(king.y - window.innerHeight * STAGE_Y) / unit}px`,
    '--from-s': String((king.size * KING_ON_BOARD) / (CROWN_W * unit)),
  };
}

export function CrownEndgame({ kind, king, prelude, onDone }: Props) {
  const doneRef = useRef(onDone);
  useEffect(() => {
    doneRef.current = onDone;
  }, [onDone]);

  useEffect(() => {
    const end = window.setTimeout(() => doneRef.current(), prelude + LENGTH_MS[kind]);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' && e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      doneRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(end);
      window.removeEventListener('keydown', onKey);
    };
  }, [kind, prelude]);

  const unit = Math.min(window.innerWidth * UNIT_W, window.innerHeight * UNIT_H);
  const color = king?.color ?? 'white';
  // A king stands where it reads: black on the light square, white on the dark.
  const seat = { '--seat-x': color === 'black' ? '-125px' : '125px' };
  const style = {
    '--u': `${unit}px`,
    '--pre': `${prelude}ms`,
    '--len': `${LENGTH_MS[kind]}ms`,
    '--stage-y': `${STAGE_Y * 100}%`,
    '--on-tile': CROWN_ON_TILE,
    ...seat,
    ...flightFrom(king, unit),
  } as CSSProperties;

  return (
    <div
      className={`victory-scene crown-end crown-end-${kind}`}
      style={style}
      onClick={() => doneRef.current()}
      role="button"
      tabIndex={0}
      aria-label={`${WORD[kind]}. Click to skip`}
    >
      <svg className="ce-stage" viewBox="-500 -500 1000 1000" aria-hidden>
        {kind === 'victory' && (
          <>
            {['ce-fixed', 'ce-turned'].map((name) => (
              <g key={name} className={name}>
                <rect className="ce-paper" x="-250" y="-250" width="500" height="500" rx="40" />
                <rect className="ce-ink" x="-220" y="-220" width="440" height="440" rx="40" />
              </g>
            ))}
            <g className="ce-flight">
              <Crown className={`ce-king is-${color}`} cy={750} />
              <Crown className="ce-gold" cy={750} />
            </g>
          </>
        )}
        {kind === 'defeat' && (
          <>
            <rect className="ce-gap" x="-250" y="-250" width="500" height="500" />
            <g className="ce-block"><Block /></g>
            <g className="ce-flight"><g className="ce-fall"><Crown className={`ce-king is-${color}`} /></g></g>
          </>
        )}
        {kind === 'draw' && (
          <g className="ce-enter">
            <rect className="ce-gap" x="-250" y="-250" width="500" height="500" />
            <g className="ce-block">
              <Block />
              {(['black', 'white'] as const).map((c) => (
                <g key={c} className={`ce-seat is-${c}`}>
                  <g className="ce-upright"><Crown className={`ce-king is-${c}`} /></g>
                </g>
              ))}
            </g>
          </g>
        )}
      </svg>
      <div className="ce-word" aria-hidden>{WORD[kind]}</div>
      <div className="victory-skip">Click to skip</div>
    </div>
  );
}
