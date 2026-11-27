'use strict';

const { spawn } = require('child_process');

/**
 * Giu vai tien trinh yt-dlp chay thuong truc (tools/ytdlp-worker.py) va chia
 * lenh cho chung, de moi lan lay luong khoi mat ~2 giay nap Python + yt-dlp.
 *
 * Moi tien trinh lam tung lenh mot; lenh thua thi xep hang. Tien trinh:
 *  - qua gio o mot lenh  -> giet han (giet rieng lenh do thi khong duoc),
 *  - chet giua chung     -> lenh dang do chay lai bang cach cu (fallback),
 *  - lam du maxJobs lenh -> cho nghi, tien trinh moi thay (phong ri bo nho).
 * Khong khoi dong duoc (thieu Python, module yt_dlp hong...) thi moi lenh di
 * duong cu trong retryMs roi moi thu lai.
 *
 * Moi lenh tra ve { code, stdout, stderr, timedOut } — giong nhau du chay
 * bang tien trinh thuong truc hay bang fallback.
 *
 * @param {object} o
 * @param {() => [string, string[]] | null} o.command lenh khoi dong tien trinh;
 *   null = khong dung duoc, cu di fallback
 * @param {(args: string[], timeoutMs: number) => Promise<object>} o.fallback
 */
function createPool({ command, fallback, size = 2, maxJobs = 200, retryMs = 10 * 60 * 1000, log = console }) {
  const workers = [];
  const queue = [];
  let nextId = 1;
  let brokenUntil = 0;
  let stopped = false;
  // Tien trinh deu unref() de khong giu may chu song khi tat. Doi lai, khi con
  // lenh chua xong thi phai co thu giu vong su kien — khong thi script goi
  // yt-dlp (tools/*) thoat luon trong luc cho tien trinh nap xong.
  let pending = 0;
  let keepAlive = null;

  function usable() {
    return size > 0 && Date.now() >= brokenUntil;
  }

  function finish(job, result) {
    if (job.settled) return;
    job.settled = true;
    clearTimeout(job.timer);
    pending -= 1;
    if (!pending && keepAlive) {
      clearInterval(keepAlive);
      keepAlive = null;
    }
    job.resolve(result);
  }

  function viaFallback(job) {
    if (job.settled) return;
    fallback(job.args, job.timeoutMs).then(
      (result) => finish(job, result),
      (err) => finish(job, { code: 1, stdout: '', stderr: String(err?.message || err), timedOut: false })
    );
  }

  function start() {
    const cmd = command();
    if (!cmd) {
      brokenUntil = Date.now() + retryMs;
      return null;
    }
    const child = spawn(cmd[0], cmd[1], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
    const w = { child, ready: false, busy: null, done: 0, retiring: false, buf: '' };
    workers.push(w);

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      w.buf += chunk;
      let end;
      while ((end = w.buf.indexOf('\n')) >= 0) {
        const line = w.buf.slice(0, end);
        w.buf = w.buf.slice(end + 1);
        onLine(w, line);
      }
    });
    child.stdin.on('error', () => {});
    // 'error' (khong chay duoc lenh) luon kem 'close', xu ly o do.
    child.on('error', () => {});
    child.on('close', () => onClose(w));
    // Tien trinh nam cho khong giu may chu song khi tat; lenh dang chay da co
    // dong ho qua gio giu roi.
    child.unref();
    child.stdin.unref?.();
    child.stdout.unref?.();
    return w;
  }

  function onLine(w, line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.ready) {
      w.ready = true;
      dispatch();
      return;
    }
    const job = w.busy;
    if (!job || msg.id !== job.id) return;
    w.busy = null;
    w.done += 1;
    finish(job, {
      code: Number.isInteger(msg.code) ? msg.code : 1,
      stdout: String(msg.stdout || ''),
      stderr: String(msg.stderr || ''),
      timedOut: false,
    });
    if (w.done >= maxJobs) retire(w);
    dispatch();
  }

  function retire(w) {
    w.retiring = true;
    // Dong stdin la tien trinh tu thoat sau lenh dang lam (neu co).
    w.child.stdin.end();
  }

  function onClose(w) {
    const index = workers.indexOf(w);
    if (index >= 0) workers.splice(index, 1);
    if (!w.ready && !w.retiring) {
      // Chet truoc khi nap xong: may nay khong chay duoc tien trinh thuong truc.
      brokenUntil = Date.now() + retryMs;
      log.warn?.('[yt-dlp] khong khoi dong duoc tien trinh thuong truc — tam goi yt-dlp kieu cu');
      for (const job of queue.splice(0)) viaFallback(job);
    }
    if (w.busy) viaFallback(w.busy);
    dispatch();
    // Thay ngay tien trinh vua nghi / bi giet, de lenh sau khoi phai cho nap.
    if (w.ready && !stopped) warmup();
  }

  function dispatch() {
    while (queue.length) {
      if (!usable()) {
        for (const job of queue.splice(0)) viaFallback(job);
        return;
      }
      const idle = workers.find((w) => w.ready && !w.busy && !w.retiring);
      if (idle) {
        assign(idle, queue.shift());
        continue;
      }
      const alive = workers.filter((w) => !w.retiring).length;
      if (alive >= size) return;
      // Khong khoi dong duoc thi start() da danh dau hong: vong sau usable()
      // sai va ca hang doi di fallback.
      start();
    }
  }

  function assign(w, job) {
    w.busy = job;
    job.timer = setTimeout(() => {
      // Python khong ngat duoc mot lenh dang chay: giet ca tien trinh, lan
      // sau dispatch() se khoi dong cai moi.
      w.busy = null;
      w.retiring = true;
      w.child.kill('SIGKILL');
      finish(job, { code: null, stdout: '', stderr: '', timedOut: true });
    }, job.timeoutMs);
    w.child.stdin.write(`${JSON.stringify({ id: job.id, args: job.args })}\n`);
  }

  function exec(args, timeoutMs) {
    return new Promise((resolve) => {
      const job = { id: nextId++, args, timeoutMs, resolve, settled: false, timer: null };
      pending += 1;
      if (!keepAlive) keepAlive = setInterval(() => {}, 60 * 60 * 1000);
      if (!usable()) {
        viaFallback(job);
        return;
      }
      queue.push(job);
      dispatch();
    });
  }

  /** Khoi dong san cho du so tien trinh, de lan lay luong dau khoi phai cho nap. */
  function warmup() {
    while (!stopped && usable() && workers.filter((w) => !w.retiring).length < size) {
      if (!start()) break;
    }
  }

  function stop() {
    stopped = true;
    for (const w of workers) {
      w.retiring = true;
      w.child.kill();
    }
  }

  return { exec, warmup, stop, stats: () => ({ workers: workers.length, queued: queue.length }) };
}

module.exports = { createPool };
