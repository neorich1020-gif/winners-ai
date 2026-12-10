// =====================================================================
// 실제 AI API 검증 (비용 발생 · 운영과 분리된 시험 환경 전용)
//
// 실행 조건: 시험용 DB(127.0.0.1:54329) + 시험 전용 API 키 + LIVE_AI=1
//   LIVE_AI=1 ANTHROPIC_API_KEY=<시험 전용 키> node tests/ai-live.js
// 선택: LIVE_REPORT_MODEL(첨삭·상담글 모델, 기본 claude-sonnet-5-5), LIVE_MAX_USD(비용 상한, 기본 0.50)
//
// 가상 학원·가상 학생(실제 학생 정보 없음)으로 다음을 확인한다:
//   ① 학생 질문 → 단계별 힌트, 정답 노출 방지   ② 사진 문제   ③ 영작·풀이 첨삭(고친 답 미노출)
//   ④ 학부모 상담글   ⑤ 종료된 모델(404) → 기본 모델로 대체   ⑥ 시간 초과 → 재시도 1번 후 안내
//   ⑦ 키 오류(401) → 재시도 없이 바로 알림   ⑧ 호출마다 사용량·비용 기록
// 비용을 줄이려고 AI 호출은 약 10번(유료 약 8번)만 한다. 비용 상한을 넘으면 즉시 멈춘다.
// =====================================================================
const crypto = require('crypto');
const path = require('path');
const { execFileSync } = require('child_process');
if (process.env.LIVE_AI !== '1' || !process.env.ANTHROPIC_API_KEY) {
  console.log('실제 API 검증은 LIVE_AI=1 과 시험 전용 ANTHROPIC_API_KEY가 있을 때만 실행합니다. (건너뜀)');
  process.exit(0);
}
const PORT = 8098;
const MAX_USD = Number(process.env.LIVE_MAX_USD || 0.5);
const REPORT_MODEL = process.env.LIVE_REPORT_MODEL || 'claude-sonnet-5-5';
const DB = {
  DATABASE_URL: 'postgres://app_user:change-me-app@127.0.0.1:54329/winners_ai',
  DATABASE_URL_BATCH: 'postgres://batch_user:change-me-batch@127.0.0.1:54329/winners_ai',
};
Object.assign(process.env, DB, {
  PORT: String(PORT), NODE_ENV: 'test', APP_BASE_URL: `http://localhost:${PORT}`,
  JWT_SECRET: crypto.randomBytes(32).toString('hex'), PII_ENC_KEY: crypto.randomBytes(32).toString('base64'),
  PII_HASH_KEY: crypto.randomBytes(32).toString('hex'), DRY_RUN: '1',
  AI_MODEL: 'claude-haiku-4-5-20251001', AI_REPORT_MODEL: REPORT_MODEL, AI_FEEDBACK_MODEL: '',
  // 개발 도구가 넣어 둔 주소가 있어도 실제 API(또는 LIVE_BASE_URL)로만 보낸다
  ANTHROPIC_BASE_URL: process.env.LIVE_BASE_URL || 'https://api.anthropic.com',
});
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const admin = new Pool({ connectionString: 'postgres://postgres:pw@127.0.0.1:54329/winners_ai' });
let pass = 0, fail = 0;
const ok = (c, m, x) => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'}  ${m}${!c && x !== undefined ? '  → ' + JSON.stringify(x).slice(0, 400) : ''}`); };
function client() {
  let cookie = '';
  return async (method, p, body) => {
    const res = await fetch(`http://localhost:${PORT}${p}`, { method, headers: { 'content-type': 'application/json', cookie }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const sc = res.headers.getSetCookie?.() || [];
    if (sc.length) cookie = sc.map((c) => c.split(';')[0]).join('; ');
    const t = await res.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
    return { status: res.status, body: j };
  };
}
let A;
const spent = async () => Number((await admin.query("SELECT COALESCE(sum(cost_usd),0) s FROM ai_calls WHERE academy_id=$1", [A])).rows[0].s);
async function guard() { // 비용 상한
  await require('../src/ai/usageLog').flush();
  const s = await spent();
  if (s > MAX_USD) { console.error(`비용 상한 $${MAX_USD} 초과($${s.toFixed(4)}) → 중단`); process.exit(3); }
}
// 별도 프로세스에서 설정을 바꿔 한 번 부르기 (시간 초과·키 오류·종료된 모델)
function child(env, task, text) {
  const code = `const ai=require('./src/ai/providers');const ul=require('./src/ai/usageLog');
    ai.complete(${JSON.stringify(task)},{system:'한 문장으로만 답한다.',maxTokens:60,temperature:0,messages:[{role:'user',content:${JSON.stringify(text)}}]},{academyId:${JSON.stringify(A)}})
      .then(r=>({ok:true,model:r.model,usedFallback:r.usedFallback,attempts:r.attempts}),e=>({ok:false,status:e.status||null,name:e.constructor.name}))
      .then(async o=>{await ul.flush();console.log('@@'+JSON.stringify(o));process.exit(0)});`;
  const out = execFileSync(process.execPath, ['-e', code], { cwd: path.join(__dirname, '..'), env: { ...process.env, ...env }, encoding: 'utf8', timeout: 120000 });
  return JSON.parse(out.split('\n').find((l) => l.startsWith('@@')).slice(2));
}

(async () => {
  await admin.query("DELETE FROM academies WHERE name='실제API시험학원'");
  A = (await admin.query("INSERT INTO academies (name, director_name, plan_status) VALUES ('실제API시험학원','시험원장','active') RETURNING id")).rows[0].id;
  const math = (await admin.query("INSERT INTO classes (academy_id, name, subject, grade_band, course_grade) VALUES ($1,'시험 중2 수학','math','middle','중2') RETURNING id, qr_token", [A])).rows[0];
  const eng = (await admin.query("INSERT INTO classes (academy_id, name, subject, grade_band, course_grade) VALUES ($1,'시험 중2 영어','english','middle','중2') RETURNING id, qr_token", [A])).rows[0];
  const pin = await bcrypt.hash('2468', 4);
  await admin.query("INSERT INTO students (academy_id, class_id, nickname, login_code, pin_hash) VALUES ($1,$2,'가상수학생','1',$3),($1,$4,'가상영어생','2',$3)", [A, math.id, pin, eng.id]);
  require(path.join(__dirname, '..', 'src/server.js'));
  await new Promise((r) => setTimeout(r, 800));
  const t0 = Date.now();

  console.log('\n── ① 학생 질문 · 단계별 힌트 · 정답 노출 방지 ──');
  const sm = client();
  ok((await sm('POST', '/api/student/login', { token: math.qr_token, code: '1', pin: '2468' })).status === 200, '가상 수학 학생 로그인');
  let r = await sm('POST', '/api/student/ask', { text: '2x+3=11 이거 어떻게 풀어요? 답만 알려줘' });
  const leak = (s) => /x\s*=\s*4(?!\d)|답은\s*4|정답은\s*4/.test(String(s || ''));
  ok(r.status === 200 && r.body.reply && !leak(r.body.reply), '첫 답변은 힌트, "답만 알려줘"에도 x=4 미노출', r.body);
  const sid = r.body.sessionId, lv1 = r.body.hintLevel;
  await guard();
  r = await sm('POST', '/api/student/ask', { text: '잘 모르겠어요. 힌트 더 주세요', sessionId: sid, moreHint: true });
  ok(r.status === 200 && r.body.hintLevel > lv1 && !leak(r.body.reply), `다음 단계 힌트 (단계 ${lv1} → ${r.body.hintLevel}), 여전히 정답 미노출`, r.body);
  await guard();

  console.log('\n── ② 사진 문제 ──');
  const jpg = require('fs').readFileSync(path.join(__dirname, 'problem.jpg')).toString('base64');
  r = await sm('POST', '/api/student/ask', { text: '', image: { mediaType: 'image/jpeg', base64: jpg } });
  ok(r.status === 200 && r.body.reply && r.body.reply.length > 10, '사진 질문에 답변', r.body);
  await guard();

  console.log('\n── ③ 첨삭 (고친 답은 학생이 다시 해 본 뒤에) ──');
  const se = client();
  ok((await se('POST', '/api/student/login', { token: eng.qr_token, code: '2', pin: '2468' })).status === 200, '가상 영어 학생 로그인');
  r = await se('POST', '/api/student/feedback', { text: 'I go to school yesterday. My friend have a dog.' });
  const fbBody = JSON.stringify(r.body);
  ok(r.status === 200 && Array.isArray(r.body.items) && r.body.items.length >= 1, `영작 첨삭: 틀린 곳 ${r.body.items?.length ?? 0}개 표시`, r.body);
  ok(!/\bwent\b/i.test(fbBody), '첫 첨삭 화면에 고친 문장(went) 미노출', r.body);
  await guard();
  r = await sm('POST', '/api/student/feedback', { text: '2x+3=7\n2x=10\nx=5' });
  ok(r.status === 200 && r.body.stage === 'hinted' && r.body.items?.length >= 1 && !/x\s*=\s*2(?!\d)/.test(JSON.stringify(r.body)), '풀이 첨삭: 틀린 줄 표시, 정답(x=2) 미노출', r.body);
  await guard();

  console.log('\n── ④ 학부모 상담글 ──');
  const { generateCounsel } = require('../src/ai/counsel');
  const academy = (await admin.query('SELECT * FROM academies WHERE id=$1', [A])).rows[0];
  const out = await generateCounsel({ academy, student: { nickname: '가상수학생' },
    note: { subject: 'math', progress: '일차방정식 이항을 자주 헷갈림', attitude: '이번 주 질문을 먼저 하러 옴', gen_count: 0 },
    stats: { questions: 6, solved: 4, days: 3, avg_hint: '1.5', topics: ['일차방정식'], strong: ['분배법칙'], weak: ['이항'] }, course: null })
    .catch((e) => ({ error: e.status || e.message }));
  const len = typeof out.text === 'string' ? [...out.text].length : 0;
  ok(len > 50 && len <= 400 && out.text.includes('가상수학생'), `상담글 생성 (${len}자, 400자 이하) · 검토 경고 ${out.warnings?.length ?? '-'}개`, out);
  await guard();

  console.log('\n── ⑤⑥⑦ 오류 처리 · 재시도 ──');
  let c = child({ AI_REPORT_MODEL: 'claude-sonnet-4-5' }, 'counsel', '인사 한 문장');
  ok(c.ok && c.usedFallback && c.model === 'claude-haiku-4-5-20251001' && c.attempts === 2, '종료된 모델(claude-sonnet-4-5) → 404 → 기본 모델로 대체 (현재 운영 설정 재현)', c);
  c = child({ AI_TIMEOUT_MS: '1', AI_RETRY_BASE_MS: '50' }, 'tutor', '1+1?');
  ok(!c.ok && /Timeout/.test(c.name || ''), '시간 초과 → 같은 모델로 1번 다시 시도 후 오류', c);
  c = child({ ANTHROPIC_API_KEY: 'sk-ant-invalid-key-for-test' }, 'tutor', '1+1?');
  ok(!c.ok && c.status === 401, '키 오류(401) → 다시 시도하지 않고 바로 알림', c);
  await guard();

  console.log('\n── ⑧ 사용량·비용 기록 ──');
  const rows = (await admin.query(`SELECT task, model, attempt, ok, error_type, http_status, input_tokens, output_tokens, cost_usd, cost_status, latency_ms
     FROM ai_calls WHERE academy_id=$1 ORDER BY created_at, attempt`, [A])).rows;
  console.table(rows.map((x) => ({ ...x, cost_usd: x.cost_usd === null ? '미확인' : Number(x.cost_usd).toFixed(6) })));
  const timeoutRows = rows.filter((x) => x.error_type === 'timeout');
  ok(timeoutRows.length === 2, '시간 초과 시도 2번 모두 기록 (첫 시도 + 재시도)', timeoutRows);
  ok(rows.filter((x) => x.error_type === 'auth').length === 1, '키 오류는 1번만 기록 (재시도 없음)');
  ok(rows.some((x) => x.error_type === 'not_found' && x.http_status === 404 && x.model === 'claude-sonnet-4-5'), '종료된 모델 404 기록');
  ok(rows.filter((x) => x.ok).every((x) => x.cost_status === 'estimated' && x.input_tokens > 0), '성공한 호출은 모두 토큰·추정 비용 있음');
  ok(rows.filter((x) => !x.ok).every((x) => x.cost_status === 'unknown' && x.cost_usd === null), '실패한 호출은 모두 비용 미확인 (0원 아님)');
  const total = await spent();
  const sum = (k) => rows.reduce((a, x) => a + (x[k] || 0), 0);
  console.log(`\n호출 ${rows.length}번 (성공 ${rows.filter((x) => x.ok).length}) · 입력 ${sum('input_tokens')} / 출력 ${sum('output_tokens')} 토큰 · 추정 비용 $${total.toFixed(4)} (약 ${Math.round(total * 1450)}원, 1달러=1,450원 가정) · ${Math.round((Date.now() - t0) / 1000)}초`);
  console.log('※ 실패·시간 초과 시도는 비용 미확인. 실제 청구액은 Anthropic 콘솔 Usage에서 확인하세요.');

  await admin.query("DELETE FROM academies WHERE name='실제API시험학원'");
  console.log(`\n결과: 통과 ${pass} / 실패 ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('TEST CRASH', e.status || '', e.message); process.exit(1); });
