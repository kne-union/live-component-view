// 测试夹具：与 @kne/live-package 的沙箱协议保持一致，避免跨仓库相对路径引用
const SANDBOX_CHANNEL = 'live-component-sandbox';

const SANDBOX_MESSAGE_TYPES = {
  READY: 'ready',
  BOOT: 'boot',
  RENDER: 'render',
  RENDERED: 'rendered',
  HEIGHT: 'height',
  ERROR: 'error',
  LOCATE: 'locate'
};

const createSandboxMessage = (instanceId, type, payload = {}) => ({
  channel: SANDBOX_CHANNEL,
  instanceId,
  type,
  payload
});

const isSandboxMessage = (event, sourceWindow, instanceId) => {
  const data = event?.data;
  if (!data || typeof data !== 'object' || data.channel !== SANDBOX_CHANNEL) {
    return false;
  }
  if (instanceId != null && data.instanceId !== instanceId) {
    return false;
  }
  return sourceWindow != null && event.source === sourceWindow;
};

const buildSandboxDocument = ({ runtimeUrl = '/live-component-sandbox.js', allowedImageOrigins = [], nonce = 'testnonce' } = {}) => {
  const policy = ["default-src 'none'", `script-src 'nonce-${nonce}'`, `img-src data: blob: ${allowedImageOrigins.join(' ')}`].join('; ');
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${policy}"></head><body><div id="live-sandbox-root"></div><script src="${runtimeUrl}" nonce="${nonce}"></script></body></html>`;
};

module.exports = {
  SANDBOX_CHANNEL,
  SANDBOX_MESSAGE_TYPES,
  createSandboxMessage,
  isSandboxMessage,
  buildSandboxDocument
};
