"""Chay yt-dlp y nhu 'python3 -m yt_dlp', chi bat them bo dem trinh phat da giai.

Moi lan lay luong, yt-dlp phai dua ca file JavaScript cua trinh phat YouTube
(vai MB) cho node phan tich roi moi giai duoc cau do. Tren NAS RK3566 buoc do
mat ~7 giay. yt-dlp co san cach luu ban trinh phat da phan tich vao thu muc
--cache-dir (muc 'challenge-solver'), lan sau chi nap ban do — nhung dang tat
cung bang mot hang so, vi file lon (~3,8 MB moi phien ban trinh phat) va yt-dlp
khong tu don. Don thi lib/ytdlp.js lo (cleanupPlayerCache).

Do tren NAS: 15-16 s khi chua co ban luu, 9 s khi da co.

Hang so do la ten noi bo cua yt-dlp, ban sau co the doi ten hay bo di. Khong
tim thay thi cu chay yt-dlp binh thuong — cham hon chu khong hong.
"""

import sys

try:
    from yt_dlp.extractor.youtube.jsc._builtin.ejs import EJSBaseJCP

    if hasattr(EJSBaseJCP, '_ENABLE_PREPROCESSED_PLAYER_CACHE'):
        EJSBaseJCP._ENABLE_PREPROCESSED_PLAYER_CACHE = True
except Exception:
    pass

import yt_dlp

if __name__ == '__main__':
    sys.exit(yt_dlp.main())
