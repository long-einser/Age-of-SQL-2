"""Gives pillar-base.png a clean stepped outline: the source edge has stray half-transparent pixels that show as dirt on bright ground.
Every row gets one solid span (the moulding step it belongs to); pixels outside it are cleared, gaps inside it take the colour next to them.
Usage: python clean-pillar-base.py <in.png> <out.png>
"""
import sys
from PIL import Image

STEPS = [(0, 14, 8, 31), (15, 31, 4, 35), (32, 33, 3, 36), (34, 34, 2, 37), (35, 41, 1, 38)]  # rows y0-y1 span x0-x1

im = Image.open(sys.argv[1]).convert('RGBA')
px = im.load()
w, h = im.size
for y0, y1, x0, x1 in STEPS:
    for y in range(y0, y1 + 1):
        for x in range(w):
            if x < x0 or x > x1:
                px[x, y] = (0, 0, 0, 0)
        c = (x0 + x1) // 2
        for x in list(range(c, x1 + 1)) + list(range(c, x0 - 1, -1)):
            r, g, b, a = px[x, y]
            if a < 255:
                step = -1 if x > c else 1
                nr, ng, nb, _ = px[x + step, y]
                px[x, y] = (nr, ng, nb, 255)
im.save(sys.argv[2])
