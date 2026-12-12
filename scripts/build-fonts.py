"""
scripts/build-fonts.py: makes the small self-hosted .woff2 files in public/fonts/.

Usage (needs Python with fonttools + brotli):
    pip install fonttools brotli
    python3 scripts/build-fonts.py <folder with the downloaded source fonts> [output folder]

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
    'fraunces': ('Fraunces[SOFT,WONK,opsz,wght].ttf', {'SOFT': 50, 'WONK': 1, 'wght': (300, 700)}, LATIN),
    'dm-mono-400': ('DMMono-Regular.ttf', {}, LATIN),
    'dm-mono-500': ('DMMono-Medium.ttf', {}, LATIN),
    'unbounded': ('Unbounded[wght].ttf', {'wght': (200, 900)}, LATIN),
    'martian-mono': ('MartianMono[wdth,wght].ttf', {'wdth': (75, 112.5), 'wght': (300, 600)}, LATIN),
    'departure-mono': ('DepartureMono-Regular.woff2', {}, LATIN),
    'bricolage': ('BricolageGrotesque[opsz,wdth,wght].ttf', {'wdth': 100, 'wght': (400, 700)}, LATIN),
    'pretendard-400': ('Pretendard-Regular.woff2', {}, 'HANGUL'),
    'pretendard-600': ('Pretendard-SemiBold.woff2', {}, 'HANGUL'),
}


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
        out = os.path.join(out_dir, name + '.woff2')
        font.flavor = 'woff2'
        font.save(out)
        print(f'{name:16} {os.path.getsize(out) / 1024:6.1f} KB')
    print(f'Hangul syllables kept: {len(hangul)}')


if __name__ == '__main__':
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    build(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else os.path.join(ROOT, 'public', 'fonts'))
