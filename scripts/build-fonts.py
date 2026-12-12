"""
scripts/build-fonts.py: makes the small self-hosted .woff2 files in public/fonts/.

Usage (needs Python with fonttools + brotli):
    pip install fonttools brotli
    python3 scripts/build-fonts.py <folder with the downloaded source fonts> [output folder]

Sources (all SIL Open Font License 1.1):
    Unbounded    https://github.com/google/fonts/tree/main/ofl/unbounded
    Martian Mono https://github.com/google/fonts/tree/main/ofl/martianmono
    Pretendard   https://github.com/orioncactus/pretendard (Pretendard-Regular/SemiBold.woff2)

Latin fonts keep only basic Latin, Latin-1 and a few symbols the UI uses.
The Korean font keeps only the Hangul syllables that appear in data/questions.json
and in the front-end files, so it stays tiny. Run the script again after adding
questions with new Korean text.
"""
import glob
import json
import os
import sys

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# Basic Latin, Latin-1, dashes, quotes, ellipsis, arrows, return symbols, check/cross marks.
LATIN = 'U+0020-007E,U+00A0-00FF,U+2013-2014,U+2018-201D,U+2022,U+2026,U+2190-2193,U+21B5,U+23CE,U+2713,U+2717'

# output name -> (source file, variable axes to limit or pin, unicodes)
# Axis values: a number pins the axis, a (min, max) pair keeps a smaller range.
FONTS = {
    # Display: wide geometric sans for the wordmark, prompts, tier names and big numbers.
    'unbounded': ('Unbounded[wght].ttf', {'wght': (300, 900)}, LATIN),
    # Text and data: monospace with a width axis (the UI uses 87.5% for text, 112.5% for the timer).
    'martian-mono': ('MartianMono[wdth,wght].ttf', {'wdth': (75, 112.5), 'wght': (300, 600)}, LATIN),
    # Korean: a Pretendard subset renamed to "Kryption Hangul" (its license reserves the name Pretendard),
    # with only the Hangul used by the game (Latin glyphs come from the fonts above).
    'hangul-400': ('Pretendard-Regular.woff2', {}, 'HANGUL'),
    'hangul-600': ('Pretendard-SemiBold.woff2', {}, 'HANGUL'),
}
# The font lab (docs/font-lab.html) also used Fraunces, DM Mono, Departure Mono and
# Bricolage Grotesque; their built files stay in docs/font-lab/fonts/.


def used_hangul():
    """Every Hangul syllable in the questions and in the front-end files."""
    text = open(os.path.join(ROOT, 'data', 'questions.json'), encoding='utf-8').read()
    for path in glob.glob(os.path.join(ROOT, 'public', '*.html')) + glob.glob(os.path.join(ROOT, 'public', '*.js')):
        text += open(path, encoding='utf-8').read()
    syllables = sorted({ch for ch in text if '가' <= ch <= '힣'})
    # Hangul punctuation the subtitles use is plain ASCII, so syllables are enough.
    return ''.join(syllables)


def build(src_dir, out_dir, only=None):
    os.makedirs(out_dir, exist_ok=True)
    hangul = used_hangul()
    for name, (src, axes, chars) in FONTS.items():
        if only and name not in only:
            continue
        font = TTFont(os.path.join(src_dir, src))
        options = subset.Options()
        options.flavor = 'woff2'
        options.layout_features = ['kern', 'liga', 'calt', 'tnum', 'lnum', 'pnum', 'case', 'ss01', 'ss02']
        options.name_IDs = ['*']
        sub = subset.Subsetter(options)
        if chars == 'HANGUL':
            sub.populate(text=hangul + ' ')
        else:
            sub.populate(unicodes=subset.parse_unicodes(chars))
        sub.subset(font)
        # Pin or narrow the variable axes after subsetting (fewer glyphs = faster, smaller).
        if axes and 'fvar' in font:
            font = instancer.instantiateVariableFont(font, axes)
        # Pretendard's license reserves its name: a subset is a modified font, so it gets its own name.
        if chars == 'HANGUL':
            weight = 'SemiBold' if name.endswith('600') else 'Regular'
            for record in list(font['name'].names):
                if record.nameID in (1, 3, 4, 6, 16, 17):
                    font['name'].removeNames(nameID=record.nameID)
            font['name'].setName('Kryption Hangul', 1, 3, 1, 0x409)
            font['name'].setName('Kryption Hangul ' + weight, 4, 3, 1, 0x409)
            font['name'].setName('KryptionHangul-' + weight, 6, 3, 1, 0x409)
            font['name'].setName('KryptionHangul-' + weight + ' (subset of Pretendard)', 3, 3, 1, 0x409)
        out = os.path.join(out_dir, name + '.woff2')
        font.flavor = 'woff2'
        font.save(out)
        print(f'{name:16} {os.path.getsize(out) / 1024:6.1f} KB')
    print(f'Hangul syllables kept: {len(hangul)}')


if __name__ == '__main__':
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    build(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else os.path.join(ROOT, 'public', 'fonts'))
