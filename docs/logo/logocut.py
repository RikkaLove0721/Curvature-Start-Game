"""
把 docs/logo/reference.jpg 抠成透明母图 logo-source.webp.

做法: 从四边向内 flood fill, 只吃 与画面边缘连通 的近白像素.
字芯本身是白的, 但被青色描边围住, 与边缘不连通, 因此不会被挖空.

用法: python docs/logo/logocut.py
产物: docs/logo/logo-source.webp (1542x959 透明 PNG 的等价物, 供后续按需缩放)
"""

import os

from PIL import Image, ImageDraw, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "reference.jpg")
OUT = os.path.join(HERE, "logo-source.webp")

KEY = (255, 0, 254)  # flood fill 标记色, 画面里不存在
THRESH = 60


def cut(path: str) -> Image.Image:
    im = Image.open(path).convert("RGB")
    w, h = im.size
    px = im.load()
    work = im.copy()
    seeds = [
        (0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1),
        (w // 2, 0), (w // 2, h - 1), (0, h // 2), (w - 1, h // 2),
    ]
    for seed in seeds:
        if px[seed] >= (150, 150, 150):
            ImageDraw.floodfill(work, seed, KEY, thresh=THRESH)

    marked = work.load()
    out = im.convert("RGBA")
    op = out.load()
    for y in range(h):
        for x in range(w):
            if marked[x, y] == KEY:
                op[x, y] = (0, 0, 0, 0)
    return out


def main() -> None:
    im = cut(SRC)
    box = im.getchannel("A").point(lambda v: 255 if v > 8 else 0).getbbox()
    if box:
        pad = 6
        x0, y0, x1, y1 = box
        im = im.crop((
            max(0, x0 - pad), max(0, y0 - pad),
            min(im.width, x1 + pad), min(im.height, y1 + pad),
        ))
    # 边缘羽化: 抠图边界是硬边, 缩小后会出锯齿
    im.putalpha(im.getchannel("A").filter(ImageFilter.GaussianBlur(0.8)))
    im.save(OUT, quality=92, method=6)
    print(f"{OUT} {im.size}")


if __name__ == "__main__":
    main()
