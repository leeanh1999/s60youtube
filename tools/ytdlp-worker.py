"""yt-dlp chay thuong truc: nap module mot lan, nhan lenh qua stdin.

Moi lan lay luong ma chay mot tien trinh Python moi thi rieng viec nap yt-dlp
da mat ~2 giay tren NAS RK3566. Tien trinh nay nap mot lan roi o yen cho lenh.
lib/ytdlp-pool.js quan ly no (so tien trinh, qua gio, khoi dong lai).

Giao thuc, moi dong mot thong diep JSON:
  vao  {"id": 1, "args": ["-J", "..."]}       y nhu doi so dong lenh cua yt-dlp
  ra   {"ready": true, "version": "..."}      mot lan, khi da nap xong
       {"id": 1, "code": 0, "stdout": "...", "stderr": "..."}

Moi lenh goi yt_dlp.main(args) voi stdout/stderr hung vao bo nho, nen ket qua
va loi giong het khi chay 'python3 -m yt_dlp args'. Moi lenh tao mot YoutubeDL
moi voi file cookie rieng cua lenh do, khong dung chung giua cac may.
"""

import io
import json
import os
import sys
import traceback

# Bat bo dem trinh phat da giai — xem tools/ytdlp-run.py.
try:
    from yt_dlp.extractor.youtube.jsc._builtin.ejs import EJSBaseJCP

    if hasattr(EJSBaseJCP, '_ENABLE_PREPROCESSED_PLAYER_CACHE'):
        EJSBaseJCP._ENABLE_PREPROCESSED_PLAYER_CACHE = True
except Exception:
    pass

import yt_dlp

try:
    from yt_dlp.version import __version__ as VERSION
except Exception:
    VERSION = ''

# Giu rieng mot ban sao cua fd 1 lam kenh tra loi, roi tro fd 1 sang stderr:
# thu gi lo ghi thang ra fd 1 (thu vien con, tien trinh con) se vao log chu
# khong chen vao giua mot dong JSON.
proto = os.fdopen(os.dup(1), 'w', encoding='utf-8')
os.dup2(2, 1)


def send(message):
    proto.write(json.dumps(message) + '\n')
    proto.flush()


def handle(args):
    out, err = io.StringIO(), io.StringIO()
    saved = sys.stdout, sys.stderr
    sys.stdout, sys.stderr = out, err
    code = 0
    try:
        yt_dlp.main(args)
    except SystemExit as stop:
        if stop.code is None:
            code = 0
        elif isinstance(stop.code, int):
            code = stop.code
        else:
            err.write(f'{stop.code}\n')
            code = 1
    except BaseException:
        traceback.print_exc(file=err)
        code = 1
    finally:
        sys.stdout, sys.stderr = saved
    return code, out.getvalue(), err.getvalue()


def serve():
    send({'ready': True, 'version': VERSION})
    for raw in iter(sys.stdin.buffer.readline, b''):
        try:
            request = json.loads(raw)
            args = [str(a) for a in request['args']]
        except (ValueError, KeyError, TypeError):
            continue
        code, out, err = handle(args)
        send({'id': request.get('id'), 'code': code, 'stdout': out, 'stderr': err})


if __name__ == '__main__':
    serve()
