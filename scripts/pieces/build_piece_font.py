"""Builds the Crown theme's chess pieces: a six-glyph font.

    pip install fonttools brotli skia-pathops
    python scripts/pieces/build_piece_font.py

The app draws a piece as a character (src/features/game/pieceGlyph.ts), so a
font changes the set without touching a component: the slides, the counter-
rotation on a turned block, the Roulette bag and the promotion picker all
keep working.

One rule set for all six, taken from the crown of the logo (the king, kept
exactly as in the design manual): one flat silhouette, sharp tips, a flat
bottom with two rounded corners, round bites, no inner lines and no stands.

Coordinates: 1000 x 1000, y down, the centre of the square at 500, 500.
"""
import math
import sys
from pathlib import Path

import pathops
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.t2CharStringPen import T2CharStringPen
from fontTools.pens.svgPathPen import SVGPathPen

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'src' / 'assets' / 'subutai-pieces.woff2'

K = 0.5522847498


def path(draw):
    p = pathops.Path()
    draw(p.getPen())
    return p


def circle(cx, cy, r):
    k = r * K

    def draw(pen):
        pen.moveTo((cx + r, cy))
        pen.curveTo((cx + r, cy + k), (cx + k, cy + r), (cx, cy + r))
        pen.curveTo((cx - k, cy + r), (cx - r, cy + k), (cx - r, cy))
        pen.curveTo((cx - r, cy - k), (cx - k, cy - r), (cx, cy - r))
        pen.curveTo((cx + k, cy - r), (cx + r, cy - k), (cx + r, cy))
        pen.closePath()

    return path(draw)


def poly(points):
    """points: (x, y) or (x, y, r) for a rounded corner."""
    n = len(points)

    def draw(pen):
        for i, pt in enumerate(points):
            x, y = pt[:2]
            r = pt[2] if len(pt) > 2 else 0
            if not r:
                (pen.lineTo if i else pen.moveTo)((x, y))
                continue
            px, py = points[i - 1][:2]
            nx, ny = points[(i + 1) % n][:2]
            a, b = math.hypot(px - x, py - y), math.hypot(nx - x, ny - y)
            s = (x + (px - x) * r / a, y + (py - y) * r / a)
            e = (x + (nx - x) * r / b, y + (ny - y) * r / b)
            (pen.lineTo if i else pen.moveTo)(s)
            pen.qCurveTo((x, y), e)
        pen.closePath()

    return path(draw)


def union(*ps):
    out = ps[0]
    for p in ps[1:]:
        out = pathops.op(out, p, pathops.PathOp.UNION)
    return out


def cut(p, *holes):
    for h in holes:
        p = pathops.op(p, h, pathops.PathOp.DIFFERENCE)
    return p


def king():
    # The crown of the manual (page 9), scaled to 740 wide: tips, valleys
    # and the two bites sit where they sit in the logo.
    s = 740 / 88.956
    ox, oy = 312.684, 435.677
    x = lambda v: 130 + (v - ox) * s
    y = lambda v: 247 + (v - oy) * s
    body = poly([
        (x(357.16), y(435.677)), (x(370.67), y(478.8)), (x(401.64), y(449.48)),
        (x(387.35), y(496.556), 40), (x(326.97), y(496.556), 40), (x(312.684), y(449.48)),
        (x(343.65), y(478.8)),
    ])
    r = 8.35 * s
    return cut(body, circle(x(370.68), y(477.5), r), circle(x(343.64), y(477.5), r))


def queen():
    # The king's crown grown taller: the middle tip lets go and becomes a
    # pearl, the two bites under it become one.
    body = poly([(116, 262), (420, 560), (580, 560), (884, 262), (752, 800, 40), (248, 800, 40)])
    return union(cut(body, circle(500, 520, 124)), circle(500, 288, 104))


def rook():
    # A crown with its tips cut flat: the same flare, two bites.
    w = 44
    slots = [
        union(circle(cx, 340, w), poly([(cx - w, 100), (cx + w, 100), (cx + w, 340), (cx - w, 340)]))
        for cx in (402, 598)
    ]
    body = poly([(212, 210), (788, 210), (738, 470), (672, 500), (706, 790, 40), (294, 790, 40), (328, 500), (262, 470)])
    return cut(body, *slots)


def bishop():
    # One tip of the crown, full height, with a slanting cut.
    def draw(pen):
        pen.moveTo((500, 140))
        pen.curveTo((622, 262), (716, 392), (716, 506))
        pen.curveTo((716, 600), (668, 664), (612, 700))
        pen.lineTo((700, 752))
        pen.qCurveTo((728, 800), (676, 800))
        pen.lineTo((324, 800))
        pen.qCurveTo((272, 800), (300, 752))
        pen.lineTo((388, 700))
        pen.curveTo((332, 664), (284, 600), (284, 506))
        pen.curveTo((284, 392), (378, 262), (500, 140))
        pen.closePath()

    slit = union(poly([(760, 208), (822, 270), (559, 533), (497, 471)]), circle(528, 502, 44))
    return cut(path(draw), slit)


def knight():
    # Straight cuts for the face, one curve for the neck, the bite at the jaw.
    def draw(pen):
        pen.moveTo((470, 140))
        pen.lineTo((588, 252))
        pen.curveTo((736, 330), (786, 520), (752, 756))
        pen.qCurveTo((746, 796), (706, 796))
        pen.lineTo((306, 796))
        pen.qCurveTo((262, 796), (270, 752))
        pen.curveTo((288, 660), (380, 620), (430, 560))
        pen.lineTo((262, 602))
        pen.lineTo((178, 488))
        pen.lineTo((408, 270))
        pen.closePath()

    return cut(path(draw), circle(398, 610, 62))


def pawn():
    return union(
        circle(500, 350, 132),
        poly([(500, 330), (676, 780, 40), (324, 780, 40)]),
    )


GLYPHS = {
    'king': (0x265A, king), 'queen': (0x265B, queen), 'rook': (0x265C, rook),
    'bishop': (0x265D, bishop), 'knight': (0x265E, knight), 'pawn': (0x265F, pawn),
}


def centred(p):
    """Centre the drawing on the square, whatever its height."""
    x0, y0, x1, y1 = p.bounds
    dx, dy = 500 - (x0 + x1) / 2, 500 - (y0 + y1) / 2
    return p, dx, dy


def main():
    order = ['.notdef', *GLYPHS]
    fb = FontBuilder(1000, isTTF=False)
    fb.setupGlyphOrder(order)
    fb.setupCharacterMap(
        {cp: name for name, (cp, _) in GLYPHS.items()},
        # The pawn is written with U+FE0E so no font draws the emoji.
        uvs=[(0x265F, 0xFE0E, None)],
    )
    empty = T2CharStringPen(1000, None).getCharString()
    strings, svg = {'.notdef': empty}, {}
    for name, (_, make) in GLYPHS.items():
        p, dx, dy = centred(make())
        pen = T2CharStringPen(1000, None)
        # y down, square 0..1000 -> y up, ascent 800 / descent 200
        p.draw(TransformPen(pen, (1, 0, 0, -1, dx, 800 - dy)))
        strings[name] = pen.getCharString()
        sp = SVGPathPen(None, ntos=lambda v: str(round(v)))
        p.draw(TransformPen(sp, (1, 0, 0, 1, dx, dy)))
        svg[name] = sp.getCommands()
    fb.setupCFF('SubutaiPieces', {'FullName': 'Subutai Pieces'}, strings, {})
    fb.setupHorizontalMetrics({n: (1000, 0) for n in order})
    fb.setupHorizontalHeader(ascent=800, descent=-200)
    fb.setupNameTable({'familyName': 'Subutai Pieces', 'styleName': 'Regular'})
    fb.setupOS2(sTypoAscender=800, sTypoDescender=-200, usWinAscent=800, usWinDescent=200)
    fb.setupPost()
    fb.font.flavor = 'woff2'
    OUT.parent.mkdir(parents=True, exist_ok=True)
    fb.save(OUT)
    print(OUT, OUT.stat().st_size, 'bytes')
    if len(sys.argv) > 1:  # a preview page next to the font, for design work
        import json
        Path(sys.argv[1]).write_text(json.dumps(svg), encoding='utf-8')


main()
