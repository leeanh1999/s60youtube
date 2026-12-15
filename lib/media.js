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
    // Be ngang khi phai ma hoa that. Bo loc thu nho tuy bo ma hoa (x264,
    // Rockchip MPP hay Intel VAAPI) nen khong nam san trong 'video'.
    width: 426,
    video: ['-r', '20', '-b:v', '300k', '-level', '2.1'],
    audio: ['-c:a', 'aac', '-b:a', '96k', '-ac', '2', '-ar', '44100'],
  },
  // May S60 3rd Edition (E72, E71, N95...) yeu hon Belle nhieu: ban gop 360p
  // (640x360, level 3.0) phat ra den hinh, tieng giat; ban 240p cua YouTube lai
  // la H.264 Main. Nen luon ma hoa lai (encode: khong bao gio chi ghep vo),
  // vua man hinh 320x240, it khung hinh, bitrate thap. maxHeight o day chi la
  // tran cua nguon dem vao ma hoa.
  s60v3: {
    label: 'Bản cho máy S60 đời cũ (E72, E71…) — khi xem bị đen hình, giật',
    ext: 'mp4',
    mux: 'mp4',
    maxHeight: 360,
    encode: true,
    width: 320,
    // Khung toi da 320x240, giu ti le nguon (video doc, man anh rong thu theo
    // chieu cao) — xem fitWidth.
    box: [320, 240],
    // Doi thong so thi tang rev: file cu trong cache mang ten khac, tu het han.
    rev: 2,
    // fps giu nhu nguon, toi da 30 (-fpsmax: nguon 25 giu 25, 60 ha 30; -r se
    // nhan doi khung cua nguon 25). 400k trung binh, tran 500k de luong RTSP
    // khong vot khi gap khung hinh day du. Van trong level 1.3: 320x240 la 300
    // macroblock x 30 = 9000/giay (tran 11880), bitrate tran 768k.
    video: ['-fpsmax', '30', '-b:v', '400k', '-maxrate', '500k', '-bufsize', '500k', '-level', '1.3'],
    audio: ['-c:a', 'aac', '-b:a', '64k', '-ac', '2', '-ar', '44100'],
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
    width: 1280,
    video: ['-b:v', '1500k', '-level', '3.1'],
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

// ---------- giai ma + ma hoa bang phan cung (Rockchip MPP / Intel VAAPI) ----------

/**
 * Video khong co ban H.264 nao dung y (thuong chi con VP9/AV1, hoac chi co ban
 * gop 360p phai ha xuong) thi buoc phai ma hoa lai. Hai loai may chu co khoi
 * ma hoa rieng ma dung duoc:
 *
 * - Rockchip (RK3566/RK3568/RK3588 — NAS ARM): h264_rkmpp. Do tren NAS RK3566:
 *   ma hoa 60 giay 240p mat 1 s thay vi 3 s bang x264. ffmpeg cua Alpine khong
 *   co *_rkmpp, nen anh Docker ARM64 mang them ban jellyfin-ffmpeg kem trinh
 *   nap glibc rieng (xem Dockerfile), chi toi qua HW_FFMPEG_PATH. Thu vien MPP
 *   phai biet ten chip moi bat khoi giai ma; trong container no khong doc duoc,
 *   nen HW_SOC (vd. 'rockchip,rk3566') duoc ghi ra file cho
 *   tools/mpp-soc-shim.c dua cho MPP. Khong dat HW_SOC thi chi ma hoa phan cung.
 *
 * - Intel co iGPU (Quick Sync, vd. i5-8500 / UHD 630): h264_vaapi qua
 *   /dev/dri/renderD128 (VAAPI_DEVICE), dung ngay ffmpeg cua Alpine + driver
 *   intel-media-driver (iHD) cai trong anh amd64. Giai ma H.264 va VP9 tren
 *   GPU, thu nho bang scale_vaapi nen khung hinh khong phai chep ve RAM. AV1
 *   thi iGPU doi 8 khong giai ma duoc, van de CPU.
 *
 * Ca hai deu ra Constrained Baseline khong B-frame — dung thu Belle doc duoc.
 *
 * Luc khoi dong thu ma hoa 1 giay bang dung chuoi lenh se dung, roi thu tung bo
 * giai ma. Dang chay ma hong thi lui tung bac: giai ma + ma hoa phan cung ->
 * chi ma hoa phan cung -> x264. Bac nao hong HW_MAX_FAILURES lan lien tiep (ma
 * bac duoi van lam duoc, tuc la loi that o phan cung chu khong phai o nguon)
 * thi tam bo bac do HW_RETRY_MS roi tu thu lai — phan cung la duong chinh, CPU
 * chi de do khi no hong, khong bo han toi lan khoi dong sau.
 */
const HW_MAX_FAILURES = 3;
const HW_RETRY_MS = 15 * 60 * 1000;
let hwFailedAt = 0;
/** Bo giai ma phan cung tam bo (hong lien tiep) va luc bo, de tra lai sau HW_RETRY_MS. */
let parkedDecoders = null;
let decodersParkedAt = 0;
let hwState = 'off'; // off | checking | ready | failed
let hwError = '';
let hwFailures = 0;
let decodeFailures = 0;
let hwBackend = null;

// Codec nguon YouTube co the gap. 'sample' la cach tao mot doan mau 1 giay
// bang CPU de thu bo giai ma luc khoi dong.
const HW_CODECS = [
  { name: 'H.264', match: /^(avc1|h264)/, ext: 'mp4', sample: ['-c:v', 'libx264', '-pix_fmt', 'yuv420p'] },
  {
    name: 'VP9',
    match: /^vp0?9/,
    ext: 'webm',
    sample: ['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8'],
  },
];
let hwDecoders = new Set(); // ten codec trong HW_CODECS da giai ma duoc

const SOC_FILE = path.join(os.tmpdir(), 's60-dt-compatible');
const VAAPI_NAME = 'va';

/**
 * Moi bo phan cung tu noi:
 *   binary()            ffmpeg nao chay duoc no
 *   present()           may co thiet bi do khong (chua thu that)
 *   env()               bien moi truong cho ffmpeg
 *   globalArgs()        dat truoc moi '-i' (khoi tao thiet bi)
 *   decodeArgs(codec)   dat ngay truoc '-i' cua luong hinh de giai ma tren chip
 *   videoArgs(p, dec)   thu nho + ma hoa H.264 Baseline theo cau hinh p
 */
const BACKENDS = {
  rkmpp: {
    id: 'rkmpp',
    label: 'Rockchip MPP',
    binary: () => config.HW_FFMPEG_PATH,
    present: () => Boolean(config.HW_FFMPEG_PATH) && fs.existsSync(config.HW_FFMPEG_PATH),
    env: () => (config.HW_SOC ? { ...process.env, MPP_DT_COMPATIBLE_FILE: SOC_FILE } : process.env),
    prepare() {
      if (!config.HW_SOC) return;
      try {
        fs.writeFileSync(SOC_FILE, `${config.HW_SOC}\0`);
      } catch (err) {
        console.warn(`[ma hoa] khong ghi duoc ${SOC_FILE}: ${err.message}`);
      }
    },
    // Khong dat HW_SOC thi thu vien MPP chi bat khoi H.264 cu, khong giai ma duoc.
    canDecode: () => Boolean(config.HW_SOC),
    globalArgs: () => [],
    decodeArgs: (codec) => ['-c:v', codec === 'VP9' ? 'vp9_rkmpp' : 'h264_rkmpp'],
    // Profile baseline cua MPP da la khong B-frame, 1 khung tham chieu.
    videoArgs: (profile) => [
      '-vf', `scale=${profile.width}:-2`,
      '-c:v', 'h264_rkmpp', '-profile:v', 'baseline', '-g', '50',
      ...profile.video,
    ],
  },
  vaapi: {
    id: 'vaapi',
    label: 'Intel Quick Sync (VAAPI)',
    binary: () => FFMPEG,
    present: () => Boolean(config.VAAPI_DEVICE) && fs.existsSync(config.VAAPI_DEVICE),
    env: () => process.env,
    prepare() {},
    canDecode: () => true,
    globalArgs: () => [
      '-init_hw_device', `vaapi=${VAAPI_NAME}:${config.VAAPI_DEVICE}`,
      '-filter_hw_device', VAAPI_NAME,
    ],
    decodeArgs: () => [
      '-hwaccel', 'vaapi',
      '-hwaccel_device', VAAPI_NAME,
      '-hwaccel_output_format', 'vaapi',
    ],
    // Giai ma tren GPU thi khung hinh da nam san trong bo nho GPU: thu nho luon
    // bang scale_vaapi. Giai ma bang CPU thi thu nho tren CPU roi day len GPU.
    videoArgs: (profile, decoded) => [
      '-vf', decoded
        ? `scale_vaapi=w=${profile.width}:h=-2:format=nv12`
        : `scale=${profile.width}:-2,format=nv12,hwupload`,
      '-c:v', 'h264_vaapi', '-profile:v', 'constrained_baseline', '-bf', '0', '-g', '50',
      ...profile.video,
    ],
  },
};

function lastLine(text) {
  return String(text || '').trim().split('\n').filter(Boolean).pop() || '';
}

/** Chay ffmpeg cua mot bo phan cung (null = ffmpeg thuong); tra ve null neu thanh cong, khong thi cau loi. */
function runHw(backend, args, timeout = 20000) {
  return new Promise((resolve) => {
    execFile(
      backend ? backend.binary() : FFMPEG,
      ['-hide_banner', '-loglevel', 'error', ...args],
      { timeout, windowsHide: true, env: backend ? backend.env() : process.env },
      (err, _stdout, stderr) => resolve(err ? lastLine(stderr) || err.message : null)
    );
  });
}

/** Thu dung chuoi lenh ma job se chay: (giai ma) -> thu nho -> ma hoa, ra null. */
function probeArgs(backend, input, decoder) {
  return [
    ...backend.globalArgs(),
    ...(decoder ? backend.decodeArgs(decoder) : []),
    ...input,
    ...backend.videoArgs(PROFILES.belle, Boolean(decoder)),
    '-an', '-f', 'null', '-',
  ];
}

function backendOrder() {
  const wanted = config.HW_ACCEL;
  if (wanted === 'auto') return [BACKENDS.rkmpp, BACKENDS.vaapi];
  return BACKENDS[wanted] ? [BACKENDS[wanted]] : [];
}

async function detectHardware() {
  hwDecoders = new Set();
  hwBackend = null;
  hwState = 'off';
  hwError = '';
  if (!config.FFMPEG_HW) return false;

  const errors = [];
  for (const backend of backendOrder()) {
    if (!backend.present()) continue;
    hwState = 'checking';
    backend.prepare();

    const encodeError = await runHw(
      backend,
      probeArgs(backend, ['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=1'], null)
    );
    if (encodeError) {
      errors.push(`${backend.label}: ${encodeError}`);
      continue;
    }
    hwBackend = backend;
    hwState = 'ready';
    hwFailures = 0;
    decodeFailures = 0;

    if (config.FFMPEG_HW_DECODE && backend.canDecode()) {
      for (const codec of HW_CODECS) {
        const sample = path.join(os.tmpdir(), `s60-hwtest-${process.pid}.${codec.ext}`);
        const error =
          // Mau tao bang ffmpeg thuong (co libx264/libvpx), chi phan giai ma moi thu tren chip.
          (await runHw(null, [
            '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=1',
            ...codec.sample, '-y', sample,
          ])) || (await runHw(backend, probeArgs(backend, ['-i', sample], codec.name)));
        fs.rmSync(sample, { force: true });
        if (!error) hwDecoders.add(codec.name);
      }
    }
    return true;
  }

  if (errors.length) {
    hwState = 'failed';
    hwError = errors.join(' | ');
  }
  return false;
}

/** Ten codec nguon co giai ma phan cung duoc (vd. 'vp09.00.21.08' -> 'VP9'), null = CPU giai ma. */
/** Het thoi gian tam bo thi dung lai phan cung (ma hoa, giai ma) da tung chay duoc. */
function reviveHardware() {
  const now = Date.now();
  if (hwState === 'failed' && hwBackend && now - hwFailedAt >= HW_RETRY_MS) {
    hwState = 'ready';
    hwFailures = 0;
    console.warn(`[ma hoa] thu lai ${hwBackend.label} sau ${HW_RETRY_MS / 60000} phut dung x264`);
  }
  if (parkedDecoders && now - decodersParkedAt >= HW_RETRY_MS) {
    hwDecoders = parkedDecoders;
    parkedDecoders = null;
    decodeFailures = 0;
    console.warn('[ma hoa] thu lai giai ma phan cung');
  }
}

function hwDecoderFor(vcodec) {
  if (!vcodec) return null;
  const codec = HW_CODECS.find((item) => item.match.test(vcodec));
  return codec && hwDecoders.has(codec.name) ? codec.name : null;
}

/** { state, error, label, decoders } — cho log luc khoi dong va trang Gioi thieu. */
function hardwareStatus() {
  return {
    state: hwState,
    error: hwError,
    label: hwBackend ? hwBackend.label : '',
    decoders: HW_CODECS.filter((c) => hwDecoders.has(c.name)).map((c) => c.name),
  };
}

/** Chi de tools/test-convert.js ep di duong phan cung bang mot lenh gia. */
function forceHardwareForTest(binary, decoders = []) {
  hwBackend = { ...BACKENDS.rkmpp, binary: () => binary, env: () => process.env };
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

/** Ten job va ten file. Muc co 'rev' thi them '-r<rev>' de doi thong so la ma hoa lai. */
function jobKey(videoId, profileId) {
  const rev = PROFILES[profileId]?.rev;
  return `${videoId}_${profileId}${rev ? `-r${rev}` : ''}`;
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
 * @param backend Bo phan cung (BACKENDS) de ma hoa, null = x264.
 * @param decoder Ten codec nguon (vd. 'VP9') de giai ma tren chip, null = CPU.
 */
function buildArgs(profile, sources, target, copy, backend = null, decoder = null) {
  const args = ['-hide_banner', '-loglevel', 'error', '-stats', '-y'];
  if (backend) args.push(...backend.globalArgs());
  sources.forEach((url, index) => {
    // Nguon dau luon la luong hinh (ban gop, hoac luong hinh rieng di truoc
    // luong tieng). Tham so giai ma dat truoc '-i' la chi ap cho nguon do.
    if (index === 0 && backend && decoder) args.push(...backend.decodeArgs(decoder));
    args.push(...inputArgs(url));
  });

  if (copy) {
    args.push('-c', 'copy');
    if (profile.audioOnly) args.push('-vn');
  } else if (profile.audioOnly) {
    args.push('-vn', ...profile.audio);
  } else if (backend) {
    args.push(...backend.videoArgs(profile, Boolean(decoder)), ...profile.audio);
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
      '-vf',
      `scale=${profile.width}:-2`,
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
    reviveHardware();
    const temp = `${job.file}.part`;
    const backend =
      !job.copy && !job.profile.audioOnly && !job.noHw && hwState === 'ready'
        ? hwBackend
        : null;
    const hw = Boolean(backend);
    const decoder = hw && !job.noHwDecode ? hwDecoderFor(job.videoCodec) : null;
    job.encoder = job.copy ? 'copy' : decoder ? `${backend.id}+dec` : hw ? backend.id : 'cpu';
    const args = buildArgs(job.profile, job.sources, temp, job.copy, backend, decoder);
    const child = spawn(hw ? backend.binary() : FFMPEG, args, {
      windowsHide: true,
      env: hw ? backend.env() : process.env,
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
        `[ma hoa] ${job.key}: ${decoder ? `giai ma ${decoder}` : 'ma hoa'} bang ${backend.label} hong (${reason})` +
          ` — lam lai ${decoder ? 'voi CPU giai ma' : 'bang x264'}`
      );
      fs.rmSync(temp, { force: true });
      job.child = null;
      job.progress = 0;
      if (decoder) job.noHwDecode = true;
      else job.noHw = true;
      execute(job).then(() => {
        if (job.status === 'done' && decoder && job.encoder === backend.id) {
          decodeFailures += 1;
          if (decodeFailures >= HW_MAX_FAILURES && hwDecoders.size) {
            parkedDecoders = hwDecoders;
            decodersParkedAt = Date.now();
            hwDecoders = new Set();
            console.warn(
              `[ma hoa] giai ma phan cung hong ${decodeFailures} lan lien tiep — de CPU giai ma ${HW_RETRY_MS / 60000} phut`
            );
          }
        } else if (job.status === 'done' && !decoder) {
          hwFailures += 1;
          if (hwFailures >= HW_MAX_FAILURES && hwState === 'ready') {
            hwState = 'failed';
            hwError = reason;
            hwFailedAt = Date.now();
            console.warn(
              `[ma hoa] phan cung hong ${hwFailures} lan lien tiep — dung x264 ${HW_RETRY_MS / 60000} phut roi thu lai`
            );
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
          // Biet chac job chay bang gi: vaapi+dec (GPU giai ma + ma hoa), vaapi
          // (GPU ma hoa), cpu (x264 / mpeg4), copy (chi ghep vo).
          console.log(
            `[ma hoa] ${job.key}: xong bang ${job.encoder} trong ${Math.round((Date.now() - job.startedAt) / 1000)}s` +
              ` (${Math.round(job.size / 1024)} KB)`
          );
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

/**
 * Be ngang de ca khung hinh nam gon trong profile.box, giu ti le nguon. Bo loc
 * thu nho cua ca ba duong (x264, VAAPI, MPP) deu chi nhan be ngang, chieu cao
 * tu tinh ('-2'), nen tinh san o day thay vi dua vao tuy chon rieng cua tung
 * bo loc. Khong biet kich thuoc nguon thi giu profile.width.
 */
function fitWidth(profile, srcWidth, srcHeight) {
  if (!profile.box || !(srcWidth > 0) || !(srcHeight > 0)) return profile.width;
  const [boxW, boxH] = profile.box;
  const width = Math.min(boxW, srcWidth, Math.floor((boxH * srcWidth) / srcHeight));
  // So chan: H.264 voi yuv420p can be ngang chan.
  return Math.max(16, width - (width % 2));
}

/** Tao (hoac lay lai) job chuyen ma. Tra ve trang thai hien tai. */
function startJob({
  videoId,
  profileId,
  sources,
  duration,
  copy = false,
  videoCodec = null,
  srcWidth = 0,
  srcHeight = 0,
}) {
  const base = PROFILES[profileId];
  if (!base) throw new Error(`Khong co cau hinh "${profileId}"`);
  const width = fitWidth(base, srcWidth, srcHeight);
  const profile = width === base.width ? base : { ...base, width };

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

/**
 * Dua job dang xep hang len dau hang: nguoi dung dang ngoi cho chinh video nay,
 * con cac job dung truoc co the chi la ma hoa truoc cho trang vua luot qua.
 */
function prioritize(job) {
  const index = queue.indexOf(job);
  if (index > 0) {
    queue.splice(index, 1);
    queue.unshift(job);
  }
}

function queueLength() {
  return queue.length;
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
  fitWidth,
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
  prioritize,
  queueLength,
  cleanup,
};
