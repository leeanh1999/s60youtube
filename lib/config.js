'use strict';

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');

/**
 * Nokia Browser giu file tinh trong bo dem rat lau, va may chu cung bao giu 1
 * ngay cho do ton 2G. Sau khi cap nhat, may cu se ghep HTML moi voi CSS cu —
 * trang hien ra be nat. Nen dinh vao duong dan mot chuoi tinh tu noi dung file:
 * doi file thi duong dan doi theo, may tai lai dung mot lan; khong doi thi giu
 * nguyen bo dem.
 */
function assetTag(names) {
  const sum = crypto.createHash('md5');
  for (const name of names) {
    try {
      sum.update(fs.readFileSync(path.join(ROOT, 'public', name)));
    } catch {
      sum.update(name);
    }
  }
  return sum.digest('hex').slice(0, 8);
}

// Moi thu can giu lai qua cac lan khoi dong nam trong DATA_DIR.
// Chay bang Docker thi tro vao volume (/data) de khong mat khi dung lai container.
const DATA_DIR = process.env.DATA_DIR || ROOT;

module.exports = {
  ROOT,
  DATA_DIR,
  PORT: Number(process.env.PORT || 8080),
  HOST: process.env.HOST || '0.0.0.0',

  CACHE_DIR: path.join(DATA_DIR, 'cache'),

  // yt-dlp giu o day ban JavaScript cua trinh phat YouTube da giai ma san.
  // De trong volume thi khoi dong lai container khong phai tai va giai lai —
  // do la phan cham nhat cua lan mo video dau tien.
  YTDLP_CACHE_DIR: path.join(DATA_DIR, 'ytdlp-cache'),

  // De mo khoa dia chi luong, yt-dlp phai chay mot doan JavaScript cua YouTube
  // bang bo giai 'EJS'. Anh Docker cai san goi yt-dlp-ejs; khi goi do thieu hoac
  // qua cu so voi ban yt-dlp dang chay thi cho no tai ban dung tu GitHub. Dat 0
  // de cam han viec tai — luc do may chu phai co san goi yt-dlp-ejs.
  YTDLP_REMOTE_EJS: process.env.YTDLP_REMOTE_EJS !== '0',

  // Goi yt-dlp qua tools/ytdlp-run.py de luu ban trinh phat YouTube da phan
  // tich (~3,8 MB moi ban, trong YTDLP_CACHE_DIR/challenge-solver). Lan lay
  // luong sau khoi phai cho node phan tich lai: tren NAS RK3566 tu 15 s con 9 s.
  // Dat 0 de goi yt-dlp nhu cu.
  YTDLP_PLAYER_CACHE: process.env.YTDLP_PLAYER_CACHE !== '0',

  // So tien trinh yt-dlp chay thuong truc (tools/ytdlp-worker.py). Nap Python
  // + yt-dlp mot lan thay vi moi lan lay luong (~2 giay tren NAS RK3566). Moi
  // tien trinh lam tung lenh mot va chiem vai chuc MB RAM. Dat 0 de tat.
  YTDLP_WORKERS: Number(process.env.YTDLP_WORKERS ?? 2),

  // Ngon ngu / vung dung cho YouTube InnerTube
  HL: process.env.YT_HL || 'vi',
  GL: process.env.YT_GL || 'VN',

  // So ket qua moi trang. Man hinh S60 nho nen de it.
  PAGE_SIZE: Number(process.env.PAGE_SIZE || 12),

  // URL video cua YouTube het han sau vai gio.
  INFO_TTL_MS: 2 * 60 * 60 * 1000,
  LIST_TTL_MS: 10 * 60 * 1000,

  // Trang video cho danh sach luong (yt-dlp) bao lau roi thi ve truoc ma khong
  // cho nua. yt-dlp phai chay han mot tien trinh Python roi hoi YouTube may
  // lan, tren NAS yeu la vai giay — trong khi phan chu cua trang chi mat nua
  // giay. Xem chi tiet o server.js.
  WATCH_WAIT_MS: Number(process.env.WATCH_WAIT_MS || 1200),

  // Xoa file da chuyen ma sau 6 tieng khong dung toi.
  CONVERT_TTL_MS: 6 * 60 * 60 * 1000,

  // UA dung khi goi YouTube tu server (khong phai UA cua dien thoai).
  DESKTOP_UA:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',

  // YouTube thuong doi dang nhap khi server goi tu IP la (VPN, VPS, mang cong ty).
  // Tro toi cookie cua chinh tai khoan ban dang dung tren may nay.
  // Vi du: YT_COOKIES_FILE=D:\s60youtube\cookies.txt
  //        YT_COOKIES_BROWSER=chrome
  COOKIES_FILE: process.env.YT_COOKIES_FILE || path.join(DATA_DIR, 'cookies.txt'),
  COOKIES_BROWSER: process.env.YT_COOKIES_BROWSER || '',

  // Moi may vao trang tu nap cookie cua chinh no; moi may mot file trong day.
  DEVICES_DIR: path.join(DATA_DIR, 'devices'),

  // Cookie chung o tren dung cho may chua tu nap cookie rieng. Mo cong ra
  // Internet thi dat YT_SHARED_COOKIES=0 — luc do moi nguoi buoc phai dang
  // nhap bang tai khoan cua chinh ho, khong ai muon nho tai khoan cua chu may.
  SHARED_COOKIES: process.env.YT_SHARED_COOKIES !== '0',

  // Cookie cua mot may khong dung toi bao nhieu ngay thi xoa han.
  DEVICE_TTL_DAYS: Number(process.env.DEVICE_TTL_DAYS || 45),

  // Dat khi chay sau reverse proxy ma proxy khong gui X-Forwarded-*.
  // Dia chi nay chi dung de in ra ma QR va duong dan trang /link.
  PUBLIC_URL: (process.env.PUBLIC_URL || '').replace(/\/+$/, ''),

  // Dia chi RTSP cong khai cua MediaMTX chay canh (xem mediamtx.yml), vd.
  // rtsp://s60tube.ddnsfree.com:8554 — RealPlayer cua may S60 doi cu (E72) chi
  // phat truc tuyen duoc qua RTSP. Bo trong thi app khong dua nut RTSP.
  RTSP_URL: (process.env.RTSP_URL || '').trim().replace(/\/+$/, ''),

  // Dat 1 de tu choi han viec nop cookie khi trang /link khong di qua HTTPS.
  // Chac chan nhat khi mo ra Internet, doi lai la trong mang nha cung phai co
  // chung chi thi moi dang nhap duoc.
  REQUIRE_SECURE_LINK: process.env.REQUIRE_SECURE_LINK === '1',

  // Sau reverse proxy thi moi ket noi deu mang IP cua proxy, nen bo dem chan
  // do ma se nham ca lang la mot nguoi. Dat TRUST_PROXY=1 de tin X-Forwarded-For
  // — chi bat khi that su co proxy dung truoc, khong thi ai cung gia duoc IP.
  TRUST_PROXY: process.env.TRUST_PROXY === '1',

  // Da dang nhap thi trang chinh hien goi y rieng cua tai khoan do. Moi lan lay
  // la mot lan goi yt-dlp (vai giay tren NAS yeu, nho la co dem 10 phut cho moi
  // may). Dat HOME_FEED=0 de tat, luc do trang chinh chi con danh sach chu de.
  HOME_FEED: process.env.HOME_FEED !== '0',

  // Cho phep chay nhieu lenh chuyen ma cung luc (NAS yeu de 1; i5-8500 6 nhan
  // de 3).
  MAX_JOBS: Number(process.env.MAX_JOBS || 1),

  // Toc do ma hoa cua x264 (khi khong co phan cung). May ARM yeu nen dat
  // 'ultrafast'; CPU Intel doi moi de 'veryfast'.
  FFMPEG_PRESET: process.env.FFMPEG_PRESET || 'veryfast',

  // Ma hoa H.264 bang phan cung khi video khong co ban H.264 (xem lib/media.js).
  // Luc khoi dong tu thu, khong duoc thi dung x264. Dat FFMPEG_HW=0 de luon
  // dung x264.
  FFMPEG_HW: process.env.FFMPEG_HW !== '0',

  // Bo phan cung nao: 'auto' (thu Rockchip MPP roi toi Intel VAAPI), 'rkmpp'
  // hoac 'vaapi'.
  HW_ACCEL: (process.env.HW_ACCEL || 'auto').trim().toLowerCase(),

  // Rockchip: HW_FFMPEG_PATH tro toi ban ffmpeg co h264_rkmpp — anh Docker
  // ARM64 dat san.
  HW_FFMPEG_PATH: process.env.HW_FFMPEG_PATH || '',

  // Intel iGPU (Quick Sync, vd. i5-8500 / UHD 630): node render cua GPU, phai
  // cap cho container qua 'devices: /dev/dri'. Dung ffmpeg thuong (FFMPEG_PATH).
  VAAPI_DEVICE: process.env.VAAPI_DEVICE || '/dev/dri/renderD128',

  // Giai ma bang phan cung (H.264, VP9) truoc khi ma hoa. Thu vien MPP can biet
  // ten chip, ma trong container no khong doc duoc: dien chuoi trong
  // /proc/device-tree/compatible cua NAS, vd. HW_SOC=rockchip,rk3566. Bo trong
  // thi chi ma hoa bang phan cung, giai ma van de CPU.
  // Dat FFMPEG_HW_DECODE=0 de tat rieng phan giai ma.
  HW_SOC: (process.env.HW_SOC || '').trim(),
  FFMPEG_HW_DECODE: process.env.FFMPEG_HW_DECODE !== '0',

  // Dinh sau /s60.css, /mini.css, /s60.js va /hd.js de may khong dung lai ban
  // cu trong bo dem.
  ASSET_TAG: assetTag(['s60.css', 'mini.css', 's60.js', 'hd.js']),

  // Docker nhet vao luc build; chay tu ma nguon thi khong co.
  BUILD_VERSION: process.env.BUILD_VERSION || 'chạy từ mã nguồn',
  BUILD_DATE: process.env.BUILD_DATE || '',
};
