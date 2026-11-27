'use strict';

const { spawn, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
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

// ---------- giai ma + ma hoa bang phan cung (Rockchip MPP) ----------

/**
 * Video khong co ban H.264 nao dung y (thuong chi con VP9/AV1, hoac chi co ban
 * gop 360p phai ha xuong) thi buoc phai ma hoa lai. Chip Rockchip (RK3566/
 * RK3568/RK3588...) co khoi giai ma va ma hoa rieng. Do tren NAS RK3566: ma
 * hoa 60 giay 240p mat 1 s thay vi 3 s bang x264, va van ra Constrained
 * Baseline khong B-frame — dung thu Belle doc duoc.
 *
 * ffmpeg cua Alpine khong co *_rkmpp, nen anh Docker ARM64 mang them ban
 * jellyfin-ffmpeg kem trinh nap glibc rieng (xem Dockerfile), chi toi qua
 * HW_FFMPEG_PATH.
 *
 * Giai ma: thu vien MPP phai biet ten chip moi bat khoi giai ma H.264/VP9 cua
 * no; trong container no khong doc duoc ten chip, nen HW_SOC (vd.
 * 'rockchip,rk3566') duoc ghi ra file cho tools/mpp-soc-shim.c dua cho MPP.
 * Khong dat HW_SOC thi chi co ma hoa phan cung. AV1 thi chip RK356x khong giai
 * ma duoc, van de CPU.
 *
 * Luc khoi dong thu ma hoa 1 giay, roi thu giai ma tung codec. Dang chay ma
 * hong thi lui tung bac: giai ma + ma hoa phan cung -> chi ma hoa phan cung ->
 * x264. Bac nao hong HW_MAX_FAILURES lan lien tiep (ma bac duoi van lam duoc,
 * tuc la loi that o phan cung chu khong phai o nguon) thi thoi dung bac do toi
 * lan khoi dong sau.
 */
let HW_FFMPEG = config.HW_FFMPEG_PATH;
const HW_MAX_FAILURES = 3;
let hwState = 'off'; // off | checking | ready | failed
let hwError = '';
let hwFailures = 0;
let decodeFailures = 0;

// Codec nguon YouTube co the gap -> bo giai ma MPP. 'sample' la cach tao mot
// doan mau 1 giay de thu bo giai ma luc khoi dong.
const HW_DECODERS = [
  {
    name: 'H.264',
    match: /^(avc1|h264)/,
    decoder: 'h264_rkmpp',
    ext: 'mp4',
    sample: ['-c:v', 'h264_rkmpp'],
  },
  {
    name: 'VP9',
    match: /^vp0?9/,
    decoder: 'vp9_rkmpp',
    ext: 'webm',
    sample: ['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8'],
  },
];
let hwDecoders = new Set();

const SOC_FILE = path.join(os.tmpdir(), 's60-dt-compatible');

/** Bien moi truong cho ffmpeg phan cung: chi cho shim file ten chip. */
function hwEnv() {
  return config.HW_SOC ? { ...process.env, MPP_DT_COMPATIBLE_FILE: SOC_FILE } : process.env;
}

function lastLine(text) {
  return String(text || '').trim().split('\n').filter(Boolean).pop() || '';
}

/** Chay ffmpeg phan cung; tra ve null neu thanh cong, khong thi cau loi. */
function runHw(args, timeout = 20000) {
  return new Promise((resolve) => {
    execFile(
      HW_FFMPEG,
      ['-hide_banner', '-loglevel', 'error', ...args],
      { timeout, windowsHide: true, env: hwEnv() },
      (err, _stdout, stderr) => resolve(err ? lastLine(stderr) || err.message : null)
    );
  });
}

async function detectHardware() {
  hwDecoders = new Set();
  if (!config.FFMPEG_HW || !HW_FFMPEG || !fs.existsSync(HW_FFMPEG)) {
    hwState = 'off';
    return false;
  }
  hwState = 'checking';
  if (config.HW_SOC) {
    try {
      fs.writeFileSync(SOC_FILE, `${config.HW_SOC}\0`);
    } catch (err) {
      console.warn(`[ma hoa] khong ghi duoc ${SOC_FILE}: ${err.message}`);
    }
  }

  const encodeError = await runHw([
    '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=10:duration=1',
    '-c:v', 'h264_rkmpp', '-profile:v', 'baseline',
    '-f', 'null', '-',
  ]);
  if (encodeError) {
    hwState = 'failed';
    hwError = encodeError;
    return false;
  }
  hwState = 'ready';
  hwError = '';

  if (config.FFMPEG_HW_DECODE) {
    for (const d of HW_DECODERS) {
      const sample = path.join(os.tmpdir(), `s60-hwtest-${process.pid}.${d.ext}`);
      const error =
        (await runHw([
          '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=10:duration=1',
          ...d.sample, '-y', sample,
        ])) || (await runHw(['-c:v', d.decoder, '-i', sample, '-f', 'null', '-']));
      fs.rmSync(sample, { force: true });
      if (!error) hwDecoders.add(d.decoder);
    }
  }
  return true;
}

/** Bo giai ma phan cung cho codec nguon (vd. 'vp09.00.21.08'), null = CPU giai ma. */
function hwDecoderFor(vcodec) {
  if (!vcodec) return null;
  const d = HW_DECODERS.find((item) => item.match.test(vcodec));
  return d && hwDecoders.has(d.decoder) ? d.decoder : null;
}

/** { state, error, decoders } — cho log luc khoi dong va trang Gioi thieu. */
function hardwareStatus() {
  return {
    state: hwState,
    error: hwError,
    decoders: HW_DECODERS.filter((d) => hwDecoders.has(d.decoder)).map((d) => d.name),
  };
}

/** Chi de tools/test-convert.js ep di duong phan cung bang mot lenh gia. */
function forceHardwareForTest(binary, decoders = []) {
  HW_FFMPEG = binary;
  hwState = 'ready';
  hwError = '';
  hwFailures = 0;
  decodeFailures = 0;
  hwDecoders = new Set(decoders);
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
function buildArgs(profile, sources, target, copy, hw = false, decoder = null) {
  const args = ['-hide_banner', '-loglevel', 'error', '-stats', '-y'];
  sources.forEach((url, index) => {
    // Nguon dau luon la luong hinh (ban gop, hoac luong hinh rieng di truoc
    // luong tieng). '-c:v' dat truoc '-i' la chon bo giai ma cho rieng nguon do.
    if (index === 0 && decoder) args.push('-c:v', decoder);
    args.push(...inputArgs(url));
  });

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
    const decoder = hw && !job.noHwDecode ? hwDecoderFor(job.videoCodec) : null;
    job.encoder = job.copy ? 'copy' : decoder ? 'mpp+mpp' : hw ? 'mpp' : 'cpu';
    const args = buildArgs(job.profile, job.sources, temp, job.copy, hw, decoder);
    const child = spawn(hw ? HW_FFMPEG : FFMPEG, args, {
      windowsHide: true,
      env: hw ? hwEnv() : process.env,
    });
    job.child = child;
    let stderrTail = '';
    let retried = false;

    // Job phan cung hong: lui mot bac va lam lai ngay, nguoi dung chi thay cho
    // lau hon. Chi tinh la loi cua bac nay khi bac duoi lam DUOC — bac duoi cung
    // hong thi loi nam o nguon (vd. YouTube tra 403), khong duoc vin vao do ma
    // tat phan cung.
    const retryLower = (reason) => {
      if (!hw || retried) return false;
      retried = true;
      console.warn(
        `[ma hoa] ${job.key}: ${decoder ? `giai ma ${decoder}` : 'ma hoa h264_rkmpp'} hong (${reason})` +
          ` — lam lai ${decoder ? 'voi CPU giai ma' : 'bang x264'}`
      );
      fs.rmSync(temp, { force: true });
      job.child = null;
      job.progress = 0;
      if (decoder) job.noHwDecode = true;
      else job.noHw = true;
      execute(job).then(() => {
        if (job.status === 'done' && decoder && job.encoder === 'mpp') {
          decodeFailures += 1;
          if (decodeFailures >= HW_MAX_FAILURES && hwDecoders.size) {
            hwDecoders = new Set();
            console.warn(`[ma hoa] giai ma phan cung hong ${decodeFailures} lan lien tiep — tu gio de CPU giai ma`);
          }
        } else if (job.status === 'done' && !decoder) {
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
      if (retryLower(err.message)) return;
      job.status = 'error';
      job.error = `Khong chay duoc ffmpeg: ${err.message}`;
      resolve();
    });

    child.on('close', (code) => {
      if (retried) return;
      job.child = null;
      if (code === 0 && fs.existsSync(temp)) {
        if (hw) hwFailures = 0;
        if (decoder) decodeFailures = 0;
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
        if (retryLower(reason)) return;
        job.status = 'error';
        job.error = reason;
        fs.rmSync(temp, { force: true });
      }
      resolve();
    });
  });
}

/** Tao (hoac lay lai) job chuyen ma. Tra ve trang thai hien tai. */
function startJob({ videoId, profileId, sources, duration, copy = false, videoCodec = null }) {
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
    videoCodec,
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
