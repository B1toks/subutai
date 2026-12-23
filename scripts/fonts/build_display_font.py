"""Cuts TeX Gyre Adventor Bold to Latin for the Crown theme's headings.

    pip install fonttools brotli
    python scripts/fonts/build_display_font.py texgyreadventor-bold.otf

Source: https://ctan.org/pkg/tex-gyre-adventor. Its licence asks for a new
name on a changed copy, so the result is called "Subutai Display".
"""
import sys
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

OUT = Path(__file__).resolve().parents[2] / 'src/assets/fonts/subutai-display-bold.woff2'

font = TTFont(sys.argv[1])
options = subset.Options()
options.layout_features = ['kern', 'liga', 'mark', 'mkmk', 'ccmp', 'locl']
options.name_IDs = [0, 1, 2, 3, 4, 5, 6, 13, 14]
cut = subset.Subsetter(options)
cut.populate(unicodes=[*range(0x20, 0x7F), *range(0xA0, 0x180), *range(0x2010, 0x2027), 0x20AC, 0x2190, 0x2192, 0x2212])
cut.subset(font)
for record in font['name'].names:
    new = {1: 'Subutai Display', 3: 'Subutai Display Bold (cut from TeX Gyre Adventor)',
           4: 'Subutai Display Bold', 6: 'SubutaiDisplay-Bold'}.get(record.nameID)
    if new:
        record.string = new
if 'CFF ' in font:
    cff = font['CFF '].cff
    cff.fontNames = ['SubutaiDisplay-Bold']
    cff.topDictIndex[0].FamilyName = 'Subutai Display'
    cff.topDictIndex[0].FullName = 'Subutai Display Bold'
font.flavor = 'woff2'
font.save(OUT)
print(OUT, OUT.stat().st_size, 'bytes')
