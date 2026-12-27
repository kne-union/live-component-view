import { getPreset, buildSandboxDocument, createSandboxMessage, SANDBOX_CHANNEL, SANDBOX_MESSAGE_TYPES } from '@kne/live-package';

let warmSeq = 0;
const buckets = new Map();
const pooledEntries = new Set();
let listenerInstalled = false;

/** 预热池开关与容量：默认 1，preset({ sandbox: { pool: false } }) 可关闭 */
const getPoolOptions = () => {
  const sandbox = getPreset().sandbox || {};
  const pool = sandbox.pool;
  if (pool === false || sandbox.src || typeof window === 'undefined' || !document.body) {
    return { enabled: false, size: 0 };
  }
  const raw = typeof pool === 'number' ? pool : (pool?.size ?? 1);
  const size = Math.max(0, Math.min(4, Number(raw) || 0));
  return { enabled: size > 0, size };
};

/** 池按沙箱文档配置签名分组；nonce 每次不同，不参与签名 */
export const getSandboxPoolKey = options => {
  const { origin = '', runtimeUrl = '', csp = {}, css = '', allowedImageOrigins = [] } = options || {};
  return JSON.stringify({ origin, runtimeUrl, csp, css, allowedImageOrigins });
};

export const getSandboxDocumentOptions = (sandboxConfig = {}, origin = '') => ({
  origin,
  runtimeUrl: sandboxConfig.runtimeUrl,
  csp: sandboxConfig.csp,
  css: sandboxConfig.css,
  allowedImageOrigins: sandboxConfig.allowedImageOrigins || []
});

const applySandboxAttributes = (iframe, documentHtml, instanceId) => {
  iframe.setAttribute('sandbox', 'allow-scripts');
  iframe.setAttribute('referrerpolicy', 'no-referrer');
  iframe.setAttribute('title', 'Live Component Sandbox');
  iframe.name = instanceId;
  iframe.setAttribute('srcdoc', documentHtml);
};

/** 创建独立沙箱 iframe；预热 iframe 离屏常驻，不移动节点、不跨组件共享 realm */
export const createSandboxFrame = ({ documentHtml, instanceId, pooled = false, key = '' }) => {
  const iframe = document.createElement('iframe');
  applySandboxAttributes(iframe, documentHtml, instanceId);
  if (pooled) {
    iframe.style.cssText = 'position:fixed;left:-9999px;top:0;width:0;height:0;border:0;visibility:hidden;pointer-events:none;';
    document.body.appendChild(iframe);
  }
  return { element: iframe, instanceId, key, ready: false, pooled, bootWasmBytes: undefined };
};

const installListener = () => {
  if (listenerInstalled || typeof window === 'undefined') {
    return;
  }
  listenerInstalled = true;
  window.addEventListener('message', event => {
    const data = event?.data;
    if (!data || typeof data !== 'object' || data.channel !== SANDBOX_CHANNEL || data.type !== SANDBOX_MESSAGE_TYPES.READY) {
      return;
    }
    for (const entry of pooledEntries) {
      if (event.source === entry.element.contentWindow) {
        if (entry.ready) {
          break;
        }
        entry.ready = true;
        // 预热 SWC wasm，使后续组件实例化命中浏览器模块缓存
        const target = entry.element.contentWindow;
        target?.postMessage(
          createSandboxMessage(entry.instanceId, SANDBOX_MESSAGE_TYPES.BOOT, {
            instanceId: entry.instanceId,
            swcWasmBytes: entry.bootWasmBytes
          }),
          '*'
        );
        break;
      }
    }
  });
};

const getBucket = key => {
  if (!buckets.has(key)) {
    buckets.set(key, []);
  }
  return buckets.get(key);
};

const schedule = callback => {
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(callback, { timeout: 500 });
  } else if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(callback);
  } else {
    setTimeout(callback, 0);
  }
};

/** 预热至配置容量；同一 key 下已在加载的 iframe 不重复创建，配置变更时回收旧 key 预热文档 */
export const ensureSandboxPoolWarm = ({ key, documentHtml, swcWasmBytes }) => {
  const { enabled, size } = getPoolOptions();
  if (!enabled || !key || !documentHtml) {
    return false;
  }
  installListener();
  buckets.forEach((entries, existingKey) => {
    if (existingKey === key) {
      return;
    }
    entries.forEach(entry => {
      entry.element?.remove();
      pooledEntries.delete(entry);
    });
    buckets.delete(existingKey);
  });
  const bucket = getBucket(key);
  // wasm 字节晚于 iframe 加载就绪时，补发 BOOT 让预热文档完成 SWC 初始化
  bucket.forEach(entry => {
    if (swcWasmBytes && !entry.bootWasmBytes) {
      entry.bootWasmBytes = swcWasmBytes;
      if (entry.ready) {
        entry.element.contentWindow?.postMessage(
          createSandboxMessage(entry.instanceId, SANDBOX_MESSAGE_TYPES.BOOT, {
            instanceId: entry.instanceId,
            swcWasmBytes
          }),
          '*'
        );
      }
    }
  });
  let created = false;
  while (bucket.length < size) {
    const warmId = `live-sandbox-warm-${++warmSeq}`;
    const entry = createSandboxFrame({ documentHtml, instanceId: warmId, pooled: true, key });
    entry.bootWasmBytes = swcWasmBytes;
    bucket.push(entry);
    pooledEntries.add(entry);
    created = true;
  }
  return created;
};

/** 组件新建独立 iframe 后调用，空闲时确保预热池保持就绪 */
export const notifySandboxFrameCreated = ({ key, documentHtml, swcWasmBytes }) => {
  const { enabled } = getPoolOptions();
  if (!enabled || !key) {
    return;
  }
  schedule(() => ensureSandboxPoolWarm({ key, documentHtml, swcWasmBytes }));
};

/** 按当前 preset 预热，供宿主入口调用 */
export const warmSandboxPoolFromPreset = () => {
  const { enabled } = getPoolOptions();
  if (!enabled) {
    return false;
  }
  const options = getSandboxDocumentOptions(getPreset().sandbox || {}, window.location.origin);
  return ensureSandboxPoolWarm({
    key: getSandboxPoolKey(options),
    documentHtml: buildSandboxDocument(options)
  });
};

export const disposeSandboxFrame = entry => {
  entry?.element?.remove();
};

/** 清空预热池（测试或页面卸载时调用） */
export const disposeSandboxPool = () => {
  pooledEntries.forEach(entry => {
    entry.element?.remove();
  });
  pooledEntries.clear();
  buckets.clear();
};

export const getSandboxPoolStats = () => ({
  buckets: Array.from(buckets.entries()).map(([key, entries]) => ({
    key,
    total: entries.length,
    ready: entries.filter(entry => entry.ready).length
  })),
  pooled: pooledEntries.size
});
