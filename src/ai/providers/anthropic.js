// =====================================================================
// AI 회사 연결: Anthropic (Claude)
//
// 멘트윈 공통 형식 → Claude API 형식으로 바꿔 보내고, 답을 다시 공통 형식으로 돌려준다.
// Claude 전용 내용(이미지 블록 모양, tool_use, 오류 종류)은 이 파일 밖으로 나가지 않는다.
// =====================================================================
const Anthropic = require('@anthropic-ai/sdk');

function createClient({ timeoutMs, maxRetries }) {
  return new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, timeout: timeoutMs, maxRetries });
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
    usage: { inputTokens: res.usage?.input_tokens ?? null, outputTokens: res.usage?.output_tokens ?? null },
    stopReason: res.stop_reason || null,
  };
}

// 다른 모델로 다시 시도해도 소용없는 오류: 키 오류(401), 크레딧 부족
const isFatal = (e) => e.status === 401 || /credit|balance|billing/i.test(String(e.message));
// SDK 시간 초과 오류는 name이 그냥 'Error'이고 종류는 생성자 이름(APIConnectionTimeoutError)에 있다 → 둘 다 본다
const isTimeout = (e) => /Timeout/.test(`${e?.constructor?.name || ''} ${e?.name || ''}`);

module.exports = { name: 'anthropic', createClient, call, isFatal, isTimeout };
