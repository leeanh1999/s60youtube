'use strict';

const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const config = require('./config');

/**
 * Cau hinh chuyen ma. H.264 Baseline + AAC-LC la thu ma trinh phat Belle doc
 * duoc chac chan nhat: khong B-frame, 1 reference frame, yuv420p.
 *
 * Day chi la duong lui. Duong chinh la xem thang online qua /stream va nghe
 * thang qua /audio, ca hai deu khong dung toi ffmpeg.
 *
 * Cac tham so "video"/"audio" duoi day chi dung khi buoc phai ma hoa that (video
 * khong co ban H.264 nao). Truong hop thuong gap thi chi ghep vo chua bang
 * -c copy, luc do chung khong duoc dung toi.
 */
const PROFILES = {
  belle: {
    label: 'Bản nhẹ 240p — khi xem online bị giật',
    ext: 'mp4',
    mux: 'mp4',
    maxHeight: 240,
    video: ['-vf', 'scale=426:-2', '-r', '20', '-b:v', '300k', '-level', '2.1'],
    audio: ['-c:a', 'aac', '-b:a', '96k', '-ac', '2', '-ar', '44100'],
  },
  // Cung mot viec ghep nhu duong /hd, khac cho la ghep ra file that roi moi
  // phat: cho vai giay, doi lai co chi muc cho ca file nen tua duoc. Duong /hd
  // phat ngay nhung khong tua duoc, nen hai muc nay bu cho nhau.
  //
  // Chi hien cho may doi moi (xem isLegacyDevice trong server.js): man hinh
  // 640x480 cua Symbian khong dung toi 720p.
  hd: {
    label: 'Tạo bản 720p tua được',
    ext: 'mp4',
    mux: 'mp4',
    maxHeight: 720,
    modernOnly: true,
    video: ['-vf', 'scale=1280:-2', '-b:v', '1500k', '-level', '3.1'],
    audio: ['-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-ar', '44100'],
  },
  audio: {
    label: 'Chỉ tiếng (.m4a) — nghe nhạc, tốn ít dung lượng',
    ext: 'm4a',
    // "ipod" la ten muxer cua ffmpeg cho .m4a — van la MP4 nhung chi co tieng.
    mux: 'ipod',
    audioOnly: true,
    audio: ['-c:a', 'aac', '-b:a', '96k', '-ac', '2', '-ar', '44100'],
  },
};

function resolveFfmpeg() {
  // Trong Docker thi ffmpeg cai san theo he dieu hanh, chi ro qua bien moi truong.
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;

  const local = path.join(
    config.ROOT,
    'bin',
    process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
  );
  if (fs.existsSync(local)) return local;

  try {
    const bundled = require('ffmpeg-static');
    if (bundled && fs.existsSync(bundled)) return bundled;
  } catch {
    // khong cai ffmpeg-static (vi du trong Docker) — dung ban cua he dieu hanh
  }
  return 'ffmpeg';
}

const FFMPEG = resolveFfmpeg();
let ffmpegReady = null;

function isAvailable() {
  if (ffmpegReady !== null) return ffmpegReady;
  try {
    require('child_process').execFileSync(FFMPEG, ['-version'], {
      stdio: 'ignore',
      timeout: 15000,
    });
    ffmpegReady = true;
  } catch {
    ffmpegReady = false;
  }
  return ffmpegReady;
}

/**
 * Anh thu nho hien tren trang chi rong khoang 160 diem (8em, xem s60.css), ma
 * ban mqdefault cua YouTube rong 320: may tai gap boi so byte can thiet roi con
 * phai thu nho lai bang chinh con chip 680MHz cua no. Thu san bang ffmpeg thi
 * moi anh chi con chung mot phan ba, va may chi phai giai ma dung so diem no ve.
 *
 * Thu la viec them: khong co ffmpeg, hoac ffmpeg tra ve thu gi khong phai JPEG,
 * thi cu dung anh goc — thua byte chu khong mat anh.
 *
 * @param {Buffer} buffer anh JPEG goc
 * @param {number} width be ngang muon co; 192 la du cho ca co chu "Rat lon"
 */
function shrinkJpeg(buffer, width = 192) {
  return new Promise((resolve) => {
    if (!isAvailable()) {
      resolve(null);
      return;
    }
    const child = spawn(
      FFMPEG,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        'pipe:0',
        // -2 de chieu cao tu tinh theo ti le va luon la so chan.
        '-vf',
        `scale=${width}:-2`,
        '-q:v',
        '5',
        '-f',
        'mjpeg',
        'pipe:1',
      ],
      { windowsHide: true }
    );

    const chunks = [];
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stderr.resume();
    child.on('error', () => resolve(null));
    // Anh be hon mot goi tin thi ffmpeg co the da bo cuoc giua duong.
    child.stdin.on('error', () => resolve(null));
    child.on('close', (code) => {
      const out = Buffer.concat(chunks);
      // FF D8 la hai byte mo dau cua moi file JPEG.
      const ok =
        code === 0 &&
        out.length > 512 &&
        out.length < buffer.length &&
        out[0] === 0xff &&
        out[1] === 0xd8;
      resolve(ok ? out : null);
    });
    child.stdin.end(buffer);
  });
}

// ---------- ma hoa bang phan cung (Rockchip MPP) ----------

/**
 * Video khong co ban H.264 nao (thuong chi con VP9/AV1) thi buoc phai ma hoa
 * lai. Chip Rockchip (RK3566/RK3568/RK3588...) co khoi ma hoa H.264 rieng: do
 * tren NAS RK3566, 60 giay video 240p mat 1 s thay vi 3 s bang x264, 720p mat
 * 14 s thay vi 21 s, va van ra Constrained Baseline khong B-frame — dung thu
 * Belle doc duoc.
 *
 * ffmpeg cua Alpine khong co h264_rkmpp, nen anh Docker ban ARM64 mang them
 * ban jellyfin-ffmpeg kem trinh nap glibc rieng (xem Dockerfile), chi toi qua
 * HW_FFMPEG_PATH. Chi dung no de MA HOA: giai ma VP9 bang MPP hong tren NAS do
 * ('Failed to init MPP context'), nen van de CPU giai ma.
 *
 * Luc khoi dong ma hoa thu mot giay. Khong duoc (khong phai chip Rockchip,
 * container chua duoc cap /dev/mpp_service...) thi cu x264 nhu cu. Dang chay ma
 * job phan cung hong thi job do tu lam lai bang x264; hong HW_MAX_FAILURES lan
 * lien tiep thi thoi han phan cung cho toi lan khoi dong sau.
 */
let HW_FFMPEG = config.HW_FFMPEG_PATH;
const HW_MAX_FAILURES = 3;
let hwState = 'off'; // off | checking | ready | failed
let hwError = '';
let hwFailures = 0;

function lastLine(text) {
  return String(text || '').trim().split('\n').filter(Boolean).pop() || '';
}

function detectHardware() {
  if (!config.FFMPEG_HW || !HW_FFMPEG || !fs.existsSync(HW_FFMPEG)) {
    hwState = 'off';
    return Promise.resolve(false);
  }
  hwState = 'checking';
  return new Promise((resolve) => {
    execFile(
      HW_FFMPEG,
      [
        '-hide_banner', '-loglevel', 'error',
        '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=10:duration=1',
        '-c:v', 'h264_rkmpp', '-profile:v', 'baseline',
        '-f', 'null', '-',
      ],
      { timeout: 20000, windowsHide: true },
      (err, _stdout, stderr) => {
        hwState = err ? 'failed' : 'ready';
        hwError = err ? lastLine(stderr) || err.message : '';
        resolve(!err);
      }
    );
  });
}

/** { state, error } — cho log luc khoi dong va trang Gioi thieu. */
function hardwareStatus() {
  return { state: hwState, error: hwError };
}

/** Chi de tools/test-convert.js ep di duong phan cung bang mot lenh gia. */
function forceHardwareForTest(binary) {
  HW_FFMPEG = binary;
  hwState = 'ready';
  hwError = '';
  hwFailures = 0;
}

fs.mkdirSync(config.CACHE_DIR, { recursive: true });

/** job: { key, status, progress, error, file, startedAt } */
const jobs = new Map();
const queue = [];
let running = 0;

function jobKey(videoId, profileId) {
  return `${videoId}_${profileId}`;
}

function outputPath(videoId, profileId) {
  const profile = PROFILES[profileId];
  return path.join(config.CACHE_DIR, `${jobKey(videoId, profileId)}.${profile.ext}`);
}

function inputArgs(url) {
  return [
    '-user_agent',
    config.DESKTOP_UA,
    '-reconnect',
    '1',
    '-reconnect_streamed',
    '1',
    '-reconnect_delay_max',
    '5',
    '-i',
    url,
  ];
}

/**
 * Ghep mot luong hinh voi mot luong tieng roi tra thang ra duong truyen, khong
 * qua file nao. Dung cho may doi moi muon xem o do phan giai cao: YouTube nay
 * hiem khi con giu ban gop san tren 360p, ma cho ghep xong ca file roi moi xem
 * duoc thi mat han cai le "bam la chay".
 *
 * '-c copy' nen day chi la chep du lieu chu khong ma hoa: NAS chip ARM van kip.
 *
 * Vo MP4 phai la ban phan manh (fragmented): vo MP4 thuong de chi muc o cuoi
 * roi quay lai dau file ghi vao, ma duong truyen thi khong quay lai duoc. Voi
 * 'frag_keyframe+empty_moov' thi ffmpeg ghi tung manh mot, byte dau tien ra
 * ngay. Doi lai la khong co chi muc cho ca file nen trinh duyet khong tua
 * duoc — muon tua thi phai qua duong tao ban san.
 */
function remuxStream(videoUrl, audioUrl) {
  const args = ['-hide_banner', '-loglevel', 'error'];
  for (const url of [videoUrl, audioUrl]) args.push(...inputArgs(url));
  args.push(
    '-map',
    '0:v:0',
    '-map',
    '1:a:0',
    '-c',
    'copy',
    '-movflags',
    'frag_keyframe+empty_moov+default_base_moof',
    '-f',
    'mp4',
    'pipe:1'
  );
  return spawn(FFMPEG, args, { windowsHide: true });
}

/**
 * @param copy Luong nguon da dung chuan Belle doc duoc, chi can ghep lai vo
 *   chua. Chep du lieu thay vi ma hoa nen nhanh gap boi tren NAS chip ARM.
 */
function buildArgs(profile, sources, target, copy, hw = false) {
  const args = ['-hide_banner', '-loglevel', 'error', '-stats', '-y'];
  for (const url of sources) args.push(...inputArgs(url));

  if (copy) {
    args.push('-c', 'copy');
    if (profile.audioOnly) args.push('-vn');
  } else if (profile.audioOnly) {
    args.push('-vn', ...profile.audio);
  } else if (hw) {
    // Profile baseline cua MPP da la khong B-frame, 1 khung tham chieu; cac
    // tham so -vf/-r/-b:v/-level trong profile dung chung duoc voi x264.
    args.push(
      '-c:v',
      'h264_rkmpp',
      '-profile:v',
      'baseline',
      '-g',
      '50',
      ...profile.video,
      ...profile.audio
    );
  } else {
    args.push(
      '-c:v',
      'libx264',
      '-profile:v',
      'baseline',
      '-preset',
      config.FFMPEG_PRESET,
      '-bf',
      '0',
      '-refs',
      '1',
      '-pix_fmt',
      'yuv420p',
      '-g',
      '50',
      ...profile.video,
      ...profile.audio
    );
  }

  if (!profile.audioOnly && sources.length === 2) {
    args.push('-map', '0:v:0', '-map', '1:a:0');
  }
  // Ghi ra file tam ".part" nen phai noi ro dinh dang: ffmpeg doan muxer theo
  // duoi file, ma ".part" thi no khong biet la gi va bo cuoc ngay tu dau.
  args.push('-movflags', '+faststart', '-f', profile.mux, target);
  return args;
}

function pump() {
  while (running < config.MAX_JOBS && queue.length) {
    const job = queue.shift();
    running += 1;
    execute(job).finally(() => {
      running -= 1;
      pump();
    });
  }
}

function execute(job) {
  return new Promise((resolve) => {
    job.status = 'running';
    job.startedAt = Date.now();
    const temp = `${job.file}.part`;
    const hw = !job.copy && !job.profile.audioOnly && !job.noHw && hwState === 'ready';
    job.encoder = job.copy ? 'copy' : hw ? 'mpp' : 'cpu';
    const args = buildArgs(job.profile, job.sources, temp, job.copy, hw);
    const child = spawn(hw ? HW_FFMPEG : FFMPEG, args, { windowsHide: true });
    job.child = child;
    let stderrTail = '';
    let retried = false;

    // Job phan cung hong: lam lai ngay bang x264, nguoi dung chi thay cho lau hon.
    // Chi tinh la loi phan cung khi x264 lam lai DUOC — x264 cung hong thi loi
    // nam o nguon (vd. YouTube tra 403), khong duoc vin vao do ma tat phan cung.
    const retryOnCpu = (reason) => {
      if (!hw || retried) return false;
      retried = true;
      console.warn(`[ma hoa] ${job.key}: phan cung hong (${reason}) — lam lai bang x264`);
      fs.rmSync(temp, { force: true });
      job.child = null;
      job.noHw = true;
      job.progress = 0;
      execute(job).then(() => {
        if (job.status === 'done') {
          hwFailures += 1;
          if (hwFailures >= HW_MAX_FAILURES && hwState === 'ready') {
            hwState = 'failed';
            hwError = reason;
            console.warn(`[ma hoa] phan cung hong ${hwFailures} lan lien tiep — tu gio dung x264`);
          }
        }
        resolve();
      });
      return true;
    };

    child.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      stderrTail = (stderrTail + text).slice(-2000);
      const match = /time=(\d+):(\d+):(\d+)/.exec(text);
      if (match && job.duration > 0) {
        const done = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
        job.progress = Math.min(99, Math.round((done / job.duration) * 100));
      }
    });

    child.on('error', (err) => {
      if (retryOnCpu(err.message)) return;
      job.status = 'error';
      job.error = `Khong chay duoc ffmpeg: ${err.message}`;
      resolve();
    });

    child.on('close', (code) => {
      if (retried) return;
      job.child = null;
      if (code === 0 && fs.existsSync(temp)) {
        if (hw) hwFailures = 0;
        try {
          fs.renameSync(temp, job.file);
          job.status = 'done';
          job.progress = 100;
          job.size = fs.statSync(job.file).size;
        } catch (err) {
          job.status = 'error';
          job.error = err.message;
        }
      } else {
        const reason = stderrTail.split('\n').filter(Boolean).slice(-2).join(' ') ||
          `ffmpeg thoat voi ma ${code}`;
        if (retryOnCpu(reason)) return;
        job.status = 'error';
        job.error = reason;
        fs.rmSync(temp, { force: true });
      }
      resolve();
    });
  });
}

/** Tao (hoac lay lai) job chuyen ma. Tra ve trang thai hien tai. */
function startJob({ videoId, profileId, sources, duration, copy = false }) {
  const profile = PROFILES[profileId];
  if (!profile) throw new Error(`Khong co cau hinh "${profileId}"`);

  const key = jobKey(videoId, profileId);
  const file = outputPath(videoId, profileId);

  if (fs.existsSync(file)) {
    const existing = jobs.get(key);
    if (!existing || existing.status !== 'running') {
      const done = {
        key,
        videoId,
        profileId,
        profile,
        file,
        status: 'done',
        progress: 100,
        size: fs.statSync(file).size,
      };
      jobs.set(key, done);
      return done;
    }
  }

  const existing = jobs.get(key);
  if (existing && (existing.status === 'queued' || existing.status === 'running')) {
    return existing;
  }

  const job = {
    key,
    videoId,
    profileId,
    profile,
    file,
    sources,
    duration,
    copy,
    status: 'queued',
    progress: 0,
    error: null,
    queuedAt: Date.now(),
  };
  jobs.set(key, job);
  queue.push(job);
  pump();
  return job;
}

function getJob(videoId, profileId) {
  const key = jobKey(videoId, profileId);
  const job = jobs.get(key);
  if (job) return job;
  const file = outputPath(videoId, profileId);
  if (fs.existsSync(file)) {
    const done = {
      key,
      videoId,
      profileId,
      profile: PROFILES[profileId],
      file,
      status: 'done',
      progress: 100,
      size: fs.statSync(file).size,
    };
    jobs.set(key, done);
    return done;
  }
  return null;
}

function queuePosition(job) {
  const index = queue.indexOf(job);
  return index < 0 ? 0 : index + 1;
}

/** Don file cu de o cung khong day. */
function cleanup() {
  let entries;
  try {
    entries = fs.readdirSync(config.CACHE_DIR);
  } catch {
    return;
  }
  const cutoff = Date.now() - config.CONVERT_TTL_MS;
  for (const name of entries) {
    const full = path.join(config.CACHE_DIR, name);
    try {
      const stat = fs.statSync(full);
      if (stat.mtimeMs < cutoff) {
        fs.rmSync(full, { force: true });
        for (const [key, job] of jobs) {
          if (job.file === full) jobs.delete(key);
        }
      }
    } catch {
      // bo qua file dang duoc ghi
    }
  }
}

module.exports = {
  PROFILES,
  FFMPEG,
  isAvailable,
  shrinkJpeg,
  remuxStream,
  detectHardware,
  hardwareStatus,
  forceHardwareForTest,
  startJob,
  getJob,
  queuePosition,
  cleanup,
};
