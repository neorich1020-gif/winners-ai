// AI 사용량·비용 기록 시험 (시험용 DB 필요, 실제 AI 호출 없음)
//   node tests/ai-usage.js
// 확인: 시도마다 기록, 재시도 비용 포함, 중복 집계 없음, 미확인 비용 구분, 원문·개인정보 미저장,
//       학원별 분리(RLS), 원장 집계 화면, 기록 실패가 학습 기능을 멈추지 않음, 보관기간 삭제, 로그에 키 없음
const crypto = require('crypto');
const PORT = 8097;
const FAKE_KEY = 'sk-ant-test-SECRETKEY1234567890';
Object.assign(process.env, {
  PORT: String(PORT), NODE_ENV: 'test', APP_BASE_URL: `http://localhost:${PORT}`,
  DATABASE_URL: 'postgres://app_user:change-me-app@127.0.0.1:54329/winners_ai',
  DATABASE_URL_BATCH: 'postgres://batch_user:change-me-batch@127.0.0.1:54329/winners_ai',
  JWT_SECRET: crypto.randomBytes(32).toString('hex'), PII_ENC_KEY: crypto.randomBytes(32).toString('base64'),
  PII_HASH_KEY: crypto.randomBytes(32).toString('hex'), DRY_RUN: '1', ASK_PER_MINUTE: '100',
  ANTHROPIC_API_KEY: FAKE_KEY, AI_MODEL: 'claude-haiku-4-5-20251001', AI_RETRY_BASE_MS: '5',
});
// 로그 모으기 (키가 새는지 확인)
const logs = [];
for (const k of ['log', 'error', 'warn']) { const o = console[k].bind(console); console[k] = (...a) => { logs.push(a.map(String).join(' ')); o(...a); }; }

const Module = require('module');
const origLoad = Module._load;
const seen = new Map();
Module._load = function (req, ...rest) {
  if (req === 'solapi') return { SolapiMessageService: class { async send() { return {}; } } };
  if (req === '@anthropic-ai/sdk') return class { constructor() { this.messages = { create: async (args) => {
    const last = JSON.stringify(args.messages.at(-1));
    if (last.includes('FAIL500')) { // 첫 시도만 서버 오류 (오류 문구에 키가 섞여 있어도 로그에 나오면 안 됨)
      const n = (seen.get('f') || 0) + 1; seen.set('f', n);
      if (n === 1) throw Object.assign(new Error(`upstream error for key ${FAKE_KEY}`), { status: 500 });
    }
    return { content: [{ type: 'text', text: '[HINT]\n[TOPIC: 일차방정식]\n양변에서 1을 빼 볼까?' }], usage: { input_tokens: 1200, output_tokens: 300 } };
  } }; } };
  return origLoad.call(this, req, ...rest);
};
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const admin = new Pool({ connectionString: 'postgres://postgres:pw@127.0.0.1:54329/winners_ai' });
let pass = 0, fail = 0;
const ok = (c, m, x) => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'}  ${m}${!c && x !== undefined ? '  → ' + JSON.stringify(x).slice(0, 300) : ''}`); };
function client() {
  let cookie = '';
  return async (method, path, body) => {
    const res = await fetch(`http://localhost:${PORT}${path}`, { method, headers: { 'content-type': 'application/json', cookie }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const sc = res.headers.getSetCookie?.() || [];
    if (sc.length) cookie = sc.map((c) => c.split(';')[0]).join('; ');
    const t = await res.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
    return { status: res.status, body: j };
  };
}

(async () => {
  for (const n of ['사용량시험학원', '사용량다른학원']) await admin.query('DELETE FROM academies WHERE name=$1', [n]);
  await admin.query("DELETE FROM staff WHERE email LIKE '%@usage.test'");
  const A = (await admin.query("INSERT INTO academies (name, director_name, plan_status) VALUES ('사용량시험학원','원장','active') RETURNING id")).rows[0].id;
  const B = (await admin.query("INSERT INTO academies (name, director_name, plan_status) VALUES ('사용량다른학원','원장','active') RETURNING id")).rows[0].id;
  await admin.query("INSERT INTO staff (academy_id, email, password_hash) VALUES ($1,'a@usage.test',$2)", [A, await bcrypt.hash('owner1234', 4)]);
  await admin.query("INSERT INTO staff (academy_id, email, password_hash) VALUES ($1,'b@usage.test',$2)", [B, await bcrypt.hash('owner1234', 4)]);
  const CA = (await admin.query("INSERT INTO classes (academy_id, name, subject, grade_band) VALUES ($1,'중2 수학','math','middle') RETURNING id, qr_token", [A])).rows[0];
  await admin.query("INSERT INTO students (academy_id, class_id, nickname, login_code, pin_hash) VALUES ($1,$2,'가상학생','7',$3)", [A, CA.id, await bcrypt.hash('2468', 4)]);

  require(require('path').join(__dirname, '..', 'src/server.js'));
  const usageLog = require('../src/ai/usageLog');
  await new Promise((r) => setTimeout(r, 800));
  const rowsA = async () => (await admin.query('SELECT * FROM ai_calls WHERE academy_id=$1 ORDER BY request_id, attempt', [A])).rows;

  console.log('\n── 1. 학생 질문 → 시도마다 1줄 ──');
  const st = client();
  let r = await st('POST', '/api/student/login', { token: CA.qr_token, code: '7', pin: '2468' });
  ok(r.status === 200, '가상 학생 로그인', r);
  r = await st('POST', '/api/student/ask', { text: '비밀질문 x+1=2 풀어줘' });
  ok(r.status === 200, '질문 답변 정상', r);
  await usageLog.flush();
  let rows = await rowsA();
  ok(rows.length === 1 && rows[0].task === 'tutor' && rows[0].ok && rows[0].attempt === 1 && rows[0].provider === 'anthropic' && rows[0].model === 'claude-haiku-4-5-20251001', '1줄: 질문창·성공·첫 시도·업체·모델', rows);
  ok(rows[0].input_tokens === 1200 && rows[0].output_tokens === 300 && Number(rows[0].cost_usd) === 0.0027 && rows[0].cost_status === 'estimated' && rows[0].price_version, '토큰·추정 비용(1200×$1 + 300×$5 = $0.0027)·단가 버전', rows[0]);
  ok(rows[0].prompt_version && rows[0].latency_ms >= 0, '프롬프트 버전·응답 시간');
  ok(!JSON.stringify(rows).includes('비밀질문') && !JSON.stringify(rows).includes('가상학생'), '질문 원문·학생 이름은 기록에 없음');

  console.log('\n── 2. 재시도 비용도 빠짐없이, 중복 없이 ──');
  r = await st('POST', '/api/student/ask', { text: 'FAIL500 2x=4' });
  ok(r.status === 200, '첫 시도 서버 오류 → 다시 시도해서 답변', r);
  await usageLog.flush();
  rows = await rowsA();
  const retried = rows.filter((x) => rows.filter((y) => y.request_id === x.request_id).length === 2);
  ok(retried.length === 2 && retried[0].attempt === 1 && !retried[0].ok && retried[0].error_type === 'server' && retried[0].http_status === 500 && retried[1].attempt === 2 && retried[1].ok, '같은 요청 번호로 시도 1(실패)·2(성공) 기록', retried);
  ok(retried[0].cost_usd === null && retried[0].cost_status === 'unknown' && retried[0].input_tokens === null, '실패 시도 비용: 0원이 아니라 미확인');
  usageLog.record({ requestId: retried[1].request_id, attempt: 2, academyId: A, task: 'tutor', provider: 'anthropic', model: 'x', ok: true, usage: { inputTokens: 9, outputTokens: 9 }, cost: { costUsd: 1, status: 'estimated', priceVersion: 'v' }, latencyMs: 1 });
  await usageLog.flush();
  ok((await rowsA()).length === 3, '같은 시도를 다시 기록해도 1줄 (중복 집계 없음)');

  console.log('\n── 3. 학원별 분리 ──');
  const app = new Pool({ connectionString: process.env.DATABASE_URL });
  const asTenant = async (aid) => { const c = await app.connect(); try { await c.query('BEGIN'); await c.query("SELECT set_config('app.academy_id',$1,true)", [aid]); return (await c.query('SELECT count(*)::int n FROM ai_calls')).rows[0].n; } finally { await c.query('ROLLBACK'); c.release(); } };
  ok(await asTenant(A) === 3 && await asTenant(B) === 0, '다른 학원 기록은 보이지 않음 (A 3줄 / B 0줄)');
  ok(await app.query("INSERT INTO ai_calls (request_id, attempt, task, provider, model, ok, cost_status, latency_ms) VALUES (gen_random_uuid(),1,'tutor','x','x',true,'unknown',1)").then(() => false, () => true), '웹 요청 계정은 기록을 쓰거나 고칠 수 없음 (조회만)');

  console.log('\n── 4. 원장 화면 집계 ──');
  const da = client(), db = client();
  await da('POST', '/api/director/login', { email: 'a@usage.test', password: 'owner1234' });
  await db('POST', '/api/director/login', { email: 'b@usage.test', password: 'owner1234' });
  r = await da('GET', '/api/director/ai-usage');
  const t = r.body.total;
  ok(r.status === 200 && t.requests === 2 && t.attempts === 3 && t.retries === 1 && t.failed_requests === 0, '이번 달 합계: 요청 2 · 시도 3 · 재시도 1 · 실패 요청 0', r.body);
  ok(Math.abs(t.cost_estimated_usd - 0.0054) < 1e-9 && t.cost_unknown_attempts === 1 && t.input_tokens === 2400, '추정 비용 $0.0054 (재시도 성공분 포함) + 미확인 1건 따로', t);
  for (const by of ['day', 'month', 'task', 'model']) { const x = await da('GET', `/api/director/ai-usage?by=${by}`); ok(x.status === 200 && x.body.rows.length === 1, `집계 단위: ${by}`, x.body.rows); }
  r = await db('GET', '/api/director/ai-usage');
  ok(r.status === 200 && r.body.total.requests === 0, '다른 학원 원장에게는 0건');
  ok((await da('GET', '/api/director/ai-usage?from=2026-12-31&to=2026-12-01')).status === 400, '기간이 거꾸로면 거절');

  console.log('\n── 5. 기록이 실패해도 학습은 계속 ──');
  await admin.query('REVOKE INSERT ON ai_calls FROM batch_user');
  r = await st('POST', '/api/student/ask', { text: '3x=9' });
  await usageLog.flush();
  ok(r.status === 200, '기록 저장이 막혀도 학생 질문은 정상 답변', r);
  ok((await rowsA()).length === 3 && logs.some((l) => l.includes('[ai-usage] 기록 실패')), '그 1건은 기록만 빠지고 경고 로그');
  await admin.query('GRANT INSERT ON ai_calls TO batch_user');

  console.log('\n── 6. 보관기간 삭제 ──');
  await admin.query("INSERT INTO ai_calls (request_id, attempt, academy_id, task, provider, model, ok, cost_status, latency_ms, created_at) VALUES (gen_random_uuid(),1,$1,'tutor','anthropic','m',true,'unknown',1, now() - interval '401 days')", [A]);
  const batch = new Pool({ connectionString: process.env.DATABASE_URL_BATCH });
  const del = await batch.query('DELETE FROM ai_calls WHERE created_at < now() - make_interval(days => $1)', [400]); // server.js 매일 새벽 작업과 같은 문장
  ok(del.rowCount === 1 && (await rowsA()).length === 3, '400일 지난 기록만 삭제 (최근 3줄 유지)');

  console.log('\n── 7. 로그에 API 키 없음 ──');
  ok(!logs.some((l) => l.includes('SECRETKEY')), '오류 메시지에 키가 섞여 있어도 로그에는 나오지 않음');

  await app.end(); await batch.end();
  console.log(`\n결과: 통과 ${pass} / 실패 ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('TEST CRASH', e); process.exit(1); });
