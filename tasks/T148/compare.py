import sys
from pathlib import Path
from PIL import Image, ImageDraw
L = Path.home() / "Library/Application Support/DROIDEX Dev/library/objects"
A = {
 "overview-desktop-light": "678c0b6734fc2121cc047eef95b973e6ae5f4af52ffac28f09f76ff04999b0c9",
 "overview-desktop-dark": "d235b362ae1c2e8a4b51253a966409feb8f9cee9306fd56d93e439cc69c174b8",
 "overview-phone-light": "7d1c050d26f12547442a6b4b0b8a7fd4ba298b573ecf5af39801c2c45ef997e7",
 "overview-phone-dark": "be5c1ef89086f77869623431951ad443d36fc7d5af8bf2bf116dcccdb3c86562",
 "search-desktop-light": "b1efc601f61467944d66d2fdc0c0a7eb40cd60a9f182ce539dcd450293536aab",
 "search-desktop-dark": "485c456218f7297871bfe02bbf07a86fdd2cee9a3859197a5e38c648bbc3432f",
 "search-phone-light": "58e70d88d447edf0db2640e21ee5653ba44209ee1aea74209f672a9c2cf35196",
 "search-phone-dark": "fc728b59b3ed0edc2a63597a0bd927efb6cfcaeadf1f855dd7c2297d8728ad96",
 "detail-desktop-light": "2e2d16905a280980ad3405b011cbbb015bdde89f7811960dddf3793080d9b324",
 "detail-desktop-dark": "42d211a78da5bdbd709e036d93ebcc3a1c6074bbfcee1d8c261c207cd236d35c",
 "detail-phone-light": "5d6b5fccb87af44dbff83c58ee8ee02029c5915b38e7dc62cb3436e3eac55870",
 "detail-phone-dark": "07b32fdc32c3d060ea16638428a8b97b0174ce37ae37390ae3342d2fce1fa791",
}
D = Path(sys.argv[1])
for name, h in A.items():
    a = Image.open(L / f"{h}.png").convert("RGB")
    b = Image.open(D / f"{name}.png").convert("RGB")
    out = Image.new("RGB", (a.width + b.width + 24, max(a.height, b.height) + 48), (255, 0, 120))
    out.paste(a, (0, 48)); out.paste(b, (a.width + 24, 48))
    d = ImageDraw.Draw(out)
    d.text((12, 8), "APPROVED", fill="white", font_size=28)
    d.text((a.width + 36, 8), "BUILT", fill="white", font_size=28)
    out.save(D / f"cmp-{name}.png")
    print(name, a.size, b.size)
