// =====================================================================
// AI 회사 연결: Anthropic (Claude)
//
// 멘트윈 공통 형식 → Claude API 형식으로 바꿔 보내고, 답을 다시 공통 형식으로 돌려준다.
// Claude 전용 내용(이미지 블록 모양, tool_use, 오류 종류)은 이 파일 밖으로 나가지 않는다.
// =====================================================================
const Anthropic = require('@anthropic-ai/sdk');

// 재시도는 SDK에 맡기지 않고(maxRetries 0) 연결 장치가 직접 한다 → 재시도 1번 1번이 비용 기록에 남는다
function createClient({ timeoutMs }) {
  return new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, timeout: timeoutMs, maxRetries: 0 });
}

// 공통 형식 content: 문자열, 또는 [{type:'text', text}, {type:'image', mediaType, data(base64)}]
function toContent(content) {
  if (typeof content === 'string') return content;
  return content.map((p) => (p.type === 'image'
    ? { type: 'image', source: { type: 'base64', media_type: p.mediaType, data: p.data } }
    : { type: 'text', text: p.text }));
}

async function call(client, { model, system, messages, maxTokens, temperature, tool }) {
  const args = {
    model,
    max_tokens: maxTokens,
    temperature,
    system,
    messages: messages.map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: toContent(m.content) })),
  };
  // 결과 형식을 고정해야 하는 기능(첨삭): 정해진 도구 하나만 쓰게 해서 JSON 모양으로 받는다
  if (tool) {
    args.tools = [{ name: tool.name, description: tool.description, input_schema: tool.schema }];
    args.tool_choice = { type: 'tool', name: tool.name };
  }
  const res = await client.messages.create(args);
  const blocks = res.content || [];
  const toolBlock = blocks.find((b) => b.type === 'tool_use');
  return {
    text: blocks.filter((b) => b.type === 'text').map((b) => b.text).join(''),
    toolInput: toolBlock ? toolBlock.input || {} : null,
    usage: normalizeUsage(res.usage),
    stopReason: res.stop_reason || null,
  };
}

// Claude 사용량 → 공통 형식. 원문·개인정보는 없고 숫자(토큰 수)만 있다.
const MAIN = new Set(['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens', 'cache_creation']);
function normalizeUsage(u) {
  if (!u || typeof u !== 'object') return null;
  const extra = {};
  (function walk(o, pre) {
    for (const [k, v] of Object.entries(o)) {
      if (!pre && MAIN.has(k)) continue;
      if (typeof v === 'number' && Number.isFinite(v)) extra[pre + k] = v;
      else if (typeof v === 'string' && /^[a-z0-9_.-]{1,32}$/i.test(v)) extra[pre + k] = v; // 예: service_tier
      else if (v && typeof v === 'object' && !Array.isArray(v) && pre.split('.').length < 3) walk(v, `${pre}${k}.`);
    }
  })(u, '');
  return {
    inputTokens: u.input_tokens ?? null,
    outputTokens: u.output_tokens ?? null,
    cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
    cacheWrite1hTokens: u.cache_creation?.ephemeral_1h_input_tokens ?? 0,
    cacheReadTokens: u.cache_read_input_tokens ?? 0,
    extra,
  };
}

// 다른 모델로 다시 시도해도 소용없는 오류: 키 오류(401), 크레딧 부족
const isFatal = (e) => e.status === 401 || /credit|balance|billing/i.test(String(e.message));
// SDK 시간 초과 오류는 name이 그냥 'Error'이고 종류는 생성자 이름(APIConnectionTimeoutError)에 있다 → 둘 다 본다
const isTimeout = (e) => /Timeout/.test(`${e?.constructor?.name || ''} ${e?.name || ''}`);
// 잠시 뒤 같은 모델로 다시 해 볼 만한 오류: 시간 초과·연결 끊김·과부하·서버 오류·요청 몰림
const isRetryable = (e) => isTimeout(e) || !e.status || [408, 409, 429].includes(e.status) || e.status >= 500;
// 기록용 오류 종류 (원문 메시지는 저장하지 않음)
function classify(e) {
  if (isTimeout(e)) return 'timeout';
  if (/credit|balance|billing/i.test(String(e.message))) return 'billing';
  const s = e.status;
  if (s === 401 || s === 403) return 'auth';
  if (s === 404) return 'not_found';
  if (s === 429) return 'rate_limit';
  if (s === 529) return 'overloaded';
  if (s >= 500) return 'server';
  if (s >= 400) return 'bad_request';
  if (!s) return 'network';
  return 'other';
}
// 서버가 '몇 초 뒤에 다시'라고 알려 주면 그 값(초)
function retryAfterMs(e) {
  const h = e.headers;
  const v = h && (typeof h.get === 'function' ? h.get('retry-after') : h['retry-after']);
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n * 1000 : null;
}

module.exports = { name: 'anthropic', createClient, call, isFatal, isTimeout, isRetryable, classify, retryAfterMs };
