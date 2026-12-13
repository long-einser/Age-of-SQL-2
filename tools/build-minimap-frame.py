"""Builds the minimap frame at its exact display size (272x152 = 240x120 canvas + 16 px frame) from frame-square-gold-gem.png.

Corners and the centre diamonds are copied unstretched; only the plain rail between them is stretched along its length. The frame is composed
at the sprite's native scale (544x304) and halved once, so every ornament keeps its proportions.
Usage: python build-minimap-frame.py <frame-square-gold-gem.png> <out.png>
"""
import sys
from PIL import Image

src = Image.open(sys.argv[1]).convert('RGBA')
SW, SH = src.size                     # 140 x 144
W, H = 544, 304                       # 2x of 272 x 152
C = 46                                # corner block (ornament reaches x/y 45)
DIA_X = (56, 84)                      # top/bottom diamond, centred on x 70
DIA_Y = (58, 86)                      # left/right diamond, centred on y 72

out = Image.new('RGBA', (W, H))

def paste(box, xy):
    out.alpha_composite(src.crop(box), xy)

def rail(box, dst_box):
    """Stretches a plain rail piece along the rail; its ends are the pixels next to corner and diamond, so no seam shows."""
    x0, y0, x1, y1 = dst_box
    out.alpha_composite(src.crop(box).resize((x1 - x0, y1 - y0), Image.BILINEAR), (x0, y0))

dw, dh = DIA_X[1] - DIA_X[0], DIA_Y[1] - DIA_Y[0]
dx, dy = (W - dw) // 2, (H - dh) // 2
rail((C, 0, DIA_X[0], C), (C, 0, dx, C))
rail((DIA_X[1], 0, SW - C, C), (dx + dw, 0, W - C, C))
rail((C, SH - C, DIA_X[0], SH), (C, H - C, dx, H))
rail((DIA_X[1], SH - C, SW - C, SH), (dx + dw, H - C, W - C, H))
rail((0, C, C, DIA_Y[0]), (0, C, C, dy))
rail((0, DIA_Y[1], C, SH - C), (0, dy + dh, C, H - C))
rail((SW - C, C, SW, DIA_Y[0]), (W - C, C, W, dy))
rail((SW - C, DIA_Y[1], SW, SH - C), (W - C, dy + dh, W, H - C))

paste((DIA_X[0], 0, DIA_X[1], C), (dx, 0))
paste((DIA_X[0], SH - C, DIA_X[1], SH), (dx, H - C))
paste((0, DIA_Y[0], C, DIA_Y[1]), (0, dy))
paste((SW - C, DIA_Y[0], SW, DIA_Y[1]), (W - C, dy))

paste((0, 0, C, C), (0, 0))
paste((SW - C, 0, SW, C), (W - C, 0))
paste((0, SH - C, C, SH), (0, H - C))
paste((SW - C, SH - C, SW, SH), (W - C, H - C))

out.resize((W // 2, H // 2), Image.LANCZOS).save(sys.argv[2])
