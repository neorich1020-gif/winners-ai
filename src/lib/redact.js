// 로그에 비밀값이 새지 않게 가리기 (API 키, Bearer 토큰, 비밀번호가 들어간 DB 주소)
function redact(s) {
  return String(s ?? '')
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***')
    .replace(/(bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1***')
    .replace(/(x-api-key["':=\s]+)[^\s"',]{6,}/gi, '$1***')
    .replace(/(postgres(?:ql)?:\/\/[^:\s/]+:)[^@\s]+@/gi, '$1***@');
}
module.exports = { redact };
