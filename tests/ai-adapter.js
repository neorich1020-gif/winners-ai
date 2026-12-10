// AI 연결 장치(Adapter) 시험: DB 없이 실행
//   node tests/ai-adapter.js
// 확인: 기능별 시간제한·재시도 설정, 공통 형식 → Claude 형식 변환, 대체 모델 규칙(키 오류·크레딧·시간 초과)
Object.assign(process.env, { AI_MODEL: 'base-model', AI_REPORT_MODEL: 'report-model', AI_FEEDBACK_MODEL: '' });
delete process.env.AI_TIMEOUT_MS; delete process.env.AI_MAX_RETRIES;

const Module = require('module');
const origLoad = Module._load;
const clients = [], calls = [];
let script = []; // 이번 호출들에 대한 가짜 결과 (함수면 throw 용)
// 실제 SDK와 같게: name은 'Error' 그대로, 종류는 클래스 이름으로만 알 수 있음
class APIConnectionTimeoutError extends Error { constructor() { super('Request timed out.'); } }
Module._load = function (req, ...rest) {
  if (req === '@anthropic-ai/sdk') {
    return class { constructor(opts) { clients.push(opts); this.messages = { create: async (args) => {
      calls.push(args);
      const next = script.shift();
      if (typeof next === 'function') throw next();
      return next || { content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 10, output_tokens: 5 } };
    } }; } };
  }
  return origLoad.call(this, req, ...rest);
};

let pass = 0, fail = 0;
const ok = (c, m, x) => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'}  ${m}${!c && x !== undefined ? '  → ' + JSON.stringify(x).slice(0, 300) : ''}`); };
const err = (status, message) => () => Object.assign(new Error(message), { status });
const ai = require('../src/ai/providers');
const { taskConfig } = require('../src/ai/models');

(async () => {
  // 1) 기능별 연결 설정 (기존 값 그대로)
  ok(clients.some((o) => o.timeout === 25000 && o.maxRetries === 1), '질문창: 25초 제한, 재시도 1번', clients);
  ok(clients.filter((o) => o.timeout === 45000 && o.maxRetries === 0).length === 2, '첨삭·상담글: 45초 제한, SDK 재시도 없음');
  ok(taskConfig('tutor').model === 'base-model' && taskConfig('counsel').model === 'report-model' && taskConfig('feedback').model === 'report-model', '모델은 환경변수에서 (첨삭 미지정 → 상담글 모델)');

  // 2) 공통 형식 → Claude 형식
  calls.length = 0;
  const r = await ai.complete('tutor', { system: 'S', maxTokens: 600, temperature: 0.4,
    messages: [{ role: 'user', content: [{ type: 'image', mediaType: 'image/png', data: 'AAA' }, { type: 'text', text: '문제' }] }, { role: 'assistant', content: '힌트' }, { role: 'user', content: '다음' }] });
  const a = calls[0];
  ok(a.model === 'base-model' && a.max_tokens === 600 && a.temperature === 0.4 && a.system === 'S', '모델·길이·온도·지시문 전달');
  ok(a.messages[0].content[0].type === 'image' && a.messages[0].content[0].source.media_type === 'image/png' && a.messages[0].content[0].source.data === 'AAA', '사진 → Claude 이미지 형식');
  ok(a.messages[1].role === 'assistant' && a.messages[2].content === '다음', '대화 순서·글자 그대로');
  ok(r.text === 'ok' && r.usage.inputTokens === 10 && r.usage.outputTokens === 5 && r.provider === 'anthropic' && r.model === 'base-model' && r.promptVersion.startsWith('tutor-') && typeof r.ms === 'number', '답: 공통 형식 (글·토큰·업체·모델·지시문 버전·시간)', r);

  calls.length = 0;
  script = [{ content: [{ type: 'tool_use', name: 'report', input: { all_correct: true } }] }];
  const t = await ai.complete('feedback', { system: 'F', maxTokens: 1500, temperature: 0.2, tool: { name: 'report', description: 'd', schema: { type: 'object' } }, messages: [{ role: 'user', content: [{ type: 'text', text: 'x' }] }] });
  ok(calls[0].tools[0].input_schema.type === 'object' && calls[0].tool_choice.name === 'report', '정해진 형식(tool) → Claude tool_use');
  ok(t.toolInput && t.toolInput.all_correct === true, '정해진 형식 답 받기');

  // 3) 대체 모델 규칙
  calls.length = 0; script = [err(529, 'Overloaded'), undefined];
  const c1 = await ai.complete('counsel', { system: 'C', maxTokens: 700, temperature: 0.7, messages: [{ role: 'user', content: 'x' }] });
  ok(calls.length === 2 && calls[1].model === 'base-model' && c1.usedFallback, '상담글: 과부하면 기본 모델로 1번 더');

  calls.length = 0; script = [err(401, 'invalid x-api-key')];
  ok(await ai.complete('counsel', { system: 'C', maxTokens: 700, messages: [{ role: 'user', content: 'x' }] }).then(() => false, (e) => e.status === 401) && calls.length === 1, '키 오류(401)는 다시 시도하지 않고 바로 알림');

  calls.length = 0; script = [err(400, 'Your credit balance is too low')];
  ok(await ai.complete('feedback', { system: 'F', maxTokens: 10, messages: [{ role: 'user', content: 'x' }] }).then(() => false, () => true) && calls.length === 1, '크레딧 부족도 바로 알림');

  calls.length = 0; script = [() => new APIConnectionTimeoutError()];
  ok(await ai.complete('feedback', { system: 'F', maxTokens: 10, messages: [{ role: 'user', content: 'x' }] }).then(() => false, () => true) && calls.length === 1, '첨삭: 시간 초과는 학생이 오래 기다리지 않게 바로 안내');

  calls.length = 0; script = [() => new APIConnectionTimeoutError(), undefined];
  ok(await ai.complete('counsel', { system: 'C', maxTokens: 10, messages: [{ role: 'user', content: 'x' }] }).then(() => calls.length === 2, () => false), '상담글: 시간 초과면 기본 모델로 1번 더');

  calls.length = 0; script = [err(500, 'server error')];
  ok(await ai.complete('tutor', { system: 'S', maxTokens: 10, messages: [{ role: 'user', content: 'x' }] }).then(() => false, () => true) && calls.length === 1, '질문창: 대체 모델 없음 (오류는 학생 안내 문구로)');

  // 4) Claude 전용 코드가 연결 파일 밖에 없는지
  const fs = require('fs'), path = require('path');
  const dir = path.join(__dirname, '..', 'src');
  const leaks = [];
  (function walk(d) { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (p.endsWith('.js') && !p.endsWith(path.join('providers', 'anthropic.js')) && /@anthropic-ai\/sdk|messages\.create/.test(fs.readFileSync(p, 'utf8'))) leaks.push(path.relative(dir, p)); } })(dir);
  ok(leaks.length === 0, 'Claude를 직접 부르는 코드는 providers/anthropic.js 한 곳뿐', leaks);

  console.log(`\n결과: 통과 ${pass} / 실패 ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
