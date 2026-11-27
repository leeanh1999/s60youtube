'use strict';

// Kiem lib/ytdlp-pool.js: chia lenh, xep hang, qua gio, chet giua chung, nghi
// sau maxJobs lenh, khong khoi dong duoc thi di fallback.
//
// Khong can Python: dung mot tien trinh Node gia noi dung giao thuc cua
// tools/ytdlp-worker.py. Lenh gia (args[0]):
//   echo X     tra stdout = "<pid>:X"
//   sleep MS   ngu MS mili giay roi tra "<pid>:slept"
//   fail       code 1, stderr co dong ERROR
//   die        thoat ngang giua lenh
//   big N      tra stdout dai N byte

const fs = require('fs');
const os = require('os');
const path = require('path');

const { createPool } = require('../lib/ytdlp-pool');

let passed = 0;
let failed = 0;

function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`  OK   ${name}`);
  } else {
    failed += 1;
    console.log(`  LOI  ${name} ${detail}`);
  }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 's60-worker-'));
const FAKE = path.join(dir, 'fake-worker.js');
fs.writeFileSync(
  FAKE,
  `
const rl = require('readline').createInterface({ input: process.stdin });
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
send({ ready: true, version: 'fake' });
let chain = Promise.resolve();
rl.on('line', (line) => {
  const { id, args } = JSON.parse(line);
  chain = chain.then(async () => {
    const [cmd, arg] = args;
    if (cmd === 'echo') send({ id, code: 0, stdout: process.pid + ':' + arg, stderr: '' });
    else if (cmd === 'sleep') {
      await new Promise((r) => setTimeout(r, Number(arg)));
      send({ id, code: 0, stdout: process.pid + ':slept', stderr: '' });
    } else if (cmd === 'fail') send({ id, code: 1, stdout: '', stderr: 'WARNING: a\\nERROR: hong roi\\n' });
    else if (cmd === 'die') process.exit(3);
    else if (cmd === 'big') send({ id, code: 0, stdout: 'x'.repeat(Number(arg)), stderr: '' });
  });
});
rl.on('close', () => process.exit(0));
`
);
const BROKEN = path.join(dir, 'broken-worker.js');
fs.writeFileSync(BROKEN, 'process.exit(1);');

const fallbackCalls = [];
function fallback(args) {
  fallbackCalls.push(args);
  return Promise.resolve({ code: 0, stdout: `fallback:${args.join(' ')}`, stderr: '', timedOut: false });
}

const quiet = { warn() {} };
const pid = (r) => r.stdout.split(':')[0];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  console.log('Chia lenh va xep hang');
  {
    const pool = createPool({ size: 2, command: () => [process.execPath, [FAKE]], fallback, log: quiet });
    const [a, b, c] = await Promise.all([
      pool.exec(['sleep', '300'], 5000),
      pool.exec(['sleep', '300'], 5000),
      pool.exec(['echo', 'ba'], 5000),
    ]);
    check('hai lenh dau chay tren hai tien trinh khac nhau', pid(a) !== pid(b), `${pid(a)} ${pid(b)}`);
    check('lenh thu ba doi roi dung lai mot trong hai', [pid(a), pid(b)].includes(pid(c)), pid(c));
    check('khong mo qua so tien trinh', pool.stats().workers === 2, JSON.stringify(pool.stats()));
    const fail = await pool.exec(['fail'], 5000);
    check('loi tra ve dung code va stderr', fail.code === 1 && /ERROR: hong roi/.test(fail.stderr));
    const big = await pool.exec(['big', String(3 * 1024 * 1024)], 5000);
    check('ket qua 3 MB doc tron mot dong', big.stdout.length === 3 * 1024 * 1024);
    check('chua dung toi fallback', fallbackCalls.length === 0);
    pool.stop();
  }

  console.log('Qua gio');
  {
    const pool = createPool({ size: 1, command: () => [process.execPath, [FAKE]], fallback, log: quiet });
    const first = await pool.exec(['echo', 'mot'], 5000);
    const slow = await pool.exec(['sleep', '5000'], 300);
    check('lenh qua gio bao timedOut', slow.timedOut === true && slow.code === null);
    const after = await pool.exec(['echo', 'sau'], 5000);
    check('lenh sau chay tren tien trinh moi', after.stdout.endsWith(':sau') && pid(after) !== pid(first));
    pool.stop();
  }

  console.log('Chet giua chung');
  {
    fallbackCalls.length = 0;
    const pool = createPool({ size: 1, command: () => [process.execPath, [FAKE]], fallback, log: quiet });
    await pool.exec(['echo', 'mot'], 5000);
    const r = await pool.exec(['die'], 5000);
    check('lenh dang do chay lai bang fallback', r.stdout === 'fallback:die' && fallbackCalls.length === 1);
    const after = await pool.exec(['echo', 'sau'], 5000);
    check('tien trinh moi thay the', after.stdout.endsWith(':sau'));
    pool.stop();
  }

  console.log('Nghi sau maxJobs lenh');
  {
    const pool = createPool({ size: 1, maxJobs: 2, command: () => [process.execPath, [FAKE]], fallback, log: quiet });
    const r1 = await pool.exec(['echo', '1'], 5000);
    const r2 = await pool.exec(['echo', '2'], 5000);
    await sleep(300);
    const r3 = await pool.exec(['echo', '3'], 5000);
    check('hai lenh dau cung mot tien trinh', pid(r1) === pid(r2));
    check('lenh thu ba sang tien trinh moi', pid(r3) !== pid(r1), `${pid(r1)} ${pid(r3)}`);
    pool.stop();
  }

  console.log('Khong khoi dong duoc');
  {
    fallbackCalls.length = 0;
    const pool = createPool({ size: 2, command: () => [process.execPath, [BROKEN]], fallback, log: quiet });
    const [a, b] = await Promise.all([pool.exec(['echo', 'a'], 5000), pool.exec(['echo', 'b'], 5000)]);
    check('ca hang doi di fallback', a.stdout === 'fallback:echo a' && b.stdout === 'fallback:echo b');
    let spawned = 0;
    const pool2 = createPool({
      size: 2,
      command: () => {
        spawned += 1;
        return [process.execPath, [BROKEN]];
      },
      fallback,
      log: quiet,
    });
    await pool2.exec(['echo', 'x'], 5000);
    const before = spawned;
    await pool2.exec(['echo', 'y'], 5000);
    check('trong luc hong khong thu khoi dong lai', spawned === before, `${before} -> ${spawned}`);
    const none = createPool({ size: 2, command: () => null, fallback, log: quiet });
    const n = await none.exec(['echo', 'z'], 5000);
    check('khong co lenh khoi dong thi di fallback', n.stdout === 'fallback:echo z');
    const off = createPool({ size: 0, command: () => [process.execPath, [FAKE]], fallback, log: quiet });
    const o = await off.exec(['echo', 'w'], 5000);
    check('size 0 la tat', o.stdout === 'fallback:echo w');
  }

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\n${passed} dung, ${failed} sai`);
  process.exitCode = failed ? 1 : 0;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
