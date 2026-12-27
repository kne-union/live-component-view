import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Spin, theme } from 'antd';
import { useIntl } from '@kne/react-intl';
import { ErrorComponent, getLibs, getPreset, buildSandboxDocument, createSandboxMessage, isSandboxMessage, SANDBOX_MESSAGE_TYPES } from '@kne/live-package';
import { isLivePackageContent } from './utils';
import { createSandboxFrame, disposeSandboxFrame, getSandboxDocumentOptions, getSandboxPoolKey, notifySandboxFrameCreated } from './sandboxPool';
import style from './iframe.module.scss';

let instanceSeq = 0;
const wasmCache = new Map();

const fetchWasmBytes = url => {
  if (!url || typeof fetch !== 'function') {
    return Promise.resolve(undefined);
  }
  if (!wasmCache.has(url)) {
    wasmCache.set(
      url,
      fetch(url)
        .then(response => (response.ok ? response.arrayBuffer() : undefined))
        .catch(() => undefined)
    );
  }
  return wasmCache.get(url);
};

/** 只有可序列化工具库能跨不透明源传递；内置 lodash/dayjs 由沙箱运行时自带 */
const getSerializableExtraLibs = (libs, builtins) => {
  const result = {};
  Object.keys(libs || {}).forEach(key => {
    if (Object.prototype.hasOwnProperty.call(builtins, key)) {
      return;
    }
    try {
      const value = JSON.parse(JSON.stringify(libs[key]));
      if (value !== undefined) {
        result[key] = value;
      }
    } catch {
      // 忽略函数等无法结构化克隆的 lib
    }
  });
  return result;
};

const pickThemeToken = token => {
  const result = {};
  Object.keys(token || {}).forEach(key => {
    const value = token[key];
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      result[key] = value;
    }
  });
  return result;
};

/** 未显式配置 wasm 地址时，按 runtimeUrl 同目录推导 .wasm，由宿主预取后桥接给沙箱 */
const resolveDefaultWasmUrl = runtimeUrl => {
  const url = String(runtimeUrl || '');
  if (/^https?:\/\//i.test(url) && /\.js(\?.*)?$/i.test(url)) {
    return url.replace(/\.js(\?.*)?$/i, '.wasm$1');
  }
  if (url.startsWith('/') && /\.js(\?.*)?$/i.test(url)) {
    return url.replace(/\.js(\?.*)?$/i, '.wasm$1');
  }
  return '';
};

const getAllowedLocateFiles = payload => {
  const files = payload?.pkg?.files;
  return files && typeof files === 'object' ? new Set(Object.keys(files)) : null;
};

/** 仅允许当前包内的相对路径，拒绝绝对路径、路径穿越与控制字符 */
const isAllowedLocateFile = (file, allowedFiles) => {
  if (typeof file !== 'string' || !file) {
    return false;
  }
  const normalized = file.replace(/\\/g, '/').replace(/^\.\//, '');
  if (normalized.startsWith('/') || normalized.split('/').includes('..') || /[\0\r\n]/.test(normalized)) {
    return false;
  }
  return allowedFiles ? allowedFiles.has(normalized) : true;
};

const IframeLiveComponentView = ({ content, pkg, file, props: runtimeProps, libs, enableSourceLocate = false, height, css, timeout, onError, onLocate }) => {
  const { locale } = useIntl();
  const { token } = theme.useToken();
  const sandboxConfig = getPreset().sandbox || {};
  const instanceIdRef = useRef(null);
  if (!instanceIdRef.current) {
    instanceIdRef.current = `live-sandbox-${++instanceSeq}`;
  }
  const instanceId = instanceIdRef.current;
  const activeFrameRef = useRef(null);
  const slotRef = useRef(null);
  const callbacksRef = useRef({ onError, onLocate });
  callbacksRef.current = { onError, onLocate };
  // LOCATE 消息校验依赖当前 payload，消息监听 effect 只绑定 instanceId，故用 ref 同步
  const locatePolicyRef = useRef({ enabled: enableSourceLocate, files: null });

  const [frameKey, setFrameKey] = useState(0);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState(null);
  const [autoHeight, setAutoHeight] = useState(0);
  const [wasmBytes, setWasmBytes] = useState(undefined);
  const bootedRef = useRef(false);
  const watchdogRef = useRef(null);
  const retryRef = useRef(0);
  const renderIdRef = useRef(0);

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const allowedImageOrigins = sandboxConfig.allowedImageOrigins || [];
  const allowedImageOriginsKey = JSON.stringify(allowedImageOrigins);
  const cspKey = JSON.stringify(sandboxConfig.csp || {});
  const documentOptions = useMemo(
    () =>
      Object.assign({}, getSandboxDocumentOptions(sandboxConfig, origin), {
        csp: JSON.parse(cspKey),
        css,
        allowedImageOrigins: JSON.parse(allowedImageOriginsKey)
      }),
    // sandboxConfig 为全局 preset 对象，关键字段单独列为依赖，避免对象引用变化导致 iframe 抖动重建
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [origin, sandboxConfig.runtimeUrl, cspKey, css, allowedImageOriginsKey]
  );
  const poolKey = useMemo(() => getSandboxPoolKey(documentOptions), [documentOptions]);
  // instanceId 在 BOOT 阶段分配，srcdoc 与实例解耦以支持预热池按配置复用
  const documentHtml = useMemo(() => buildSandboxDocument(Object.assign({}, documentOptions, { instanceId: '' })), [documentOptions]);

  const propsKey = JSON.stringify(runtimeProps || {});
  const libsKey = JSON.stringify(Object.keys(libs || {}).sort());
  const themeToken = useMemo(() => pickThemeToken(token), [token]);
  const themeKey = JSON.stringify(themeToken);
  const extraLibs = useMemo(() => getSerializableExtraLibs(libs, getLibs()), [libsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const payload = useMemo(
    () => ({
      content,
      pkg,
      file,
      isPackage: Boolean(pkg || file || isLivePackageContent(content)),
      props: runtimeProps || {},
      libs: extraLibs,
      enableSourceLocate,
      locale,
      themeToken,
      resetKey: `${propsKey}|${libsKey}|${themeKey}|${locale}|${enableSourceLocate}`
    }),
    // propsKey / libsKey / themeKey 为稳定签名
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [content, pkg, file, propsKey, libsKey, themeKey, locale, enableSourceLocate, extraLibs, themeToken]
  );
  locatePolicyRef.current = {
    enabled: enableSourceLocate,
    files: getAllowedLocateFiles(payload)
  };

  const swcWasmUrl = sandboxConfig.swcWasmUrl || resolveDefaultWasmUrl(sandboxConfig.runtimeUrl);
  useEffect(() => {
    let cancelled = false;
    fetchWasmBytes(swcWasmUrl).then(bytes => {
      if (!cancelled) {
        setWasmBytes(bytes);
        notifySandboxFrameCreated({ key: poolKey, documentHtml, swcWasmBytes: bytes });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [swcWasmUrl, poolKey, documentHtml]);

  useEffect(() => {
    retryRef.current = 0;
  }, [content, pkg, file, propsKey, libsKey, themeKey, locale, enableSourceLocate]);

  // 预热池由 notifySandboxFrameCreated 在空闲时保活

  useEffect(() => {
    const handleMessage = event => {
      const target = activeFrameRef.current?.element.contentWindow;
      if (!isSandboxMessage(event, target, instanceId)) {
        return;
      }
      const { type, payload: data } = event.data;
      if (type === SANDBOX_MESSAGE_TYPES.READY) {
        setReady(true);
        return;
      }
      if (type === SANDBOX_MESSAGE_TYPES.RENDERED || type === SANDBOX_MESSAGE_TYPES.HEIGHT) {
        clearTimeout(watchdogRef.current);
        if (typeof data.height === 'number') {
          setAutoHeight(data.height);
        }
        return;
      }
      if (type === SANDBOX_MESSAGE_TYPES.ERROR) {
        clearTimeout(watchdogRef.current);
        const nextError = new Error(data.message || '沙箱渲染失败');
        nextError.stack = data.stack;
        setError(nextError);
        callbacksRef.current.onError?.(nextError);
        return;
      }
      if (type === SANDBOX_MESSAGE_TYPES.LOCATE) {
        const policy = locatePolicyRef.current;
        if (!policy.enabled || !isAllowedLocateFile(data?.file, policy.files)) {
          return;
        }
        callbacksRef.current.onLocate?.(data);
      }
    };
    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      clearTimeout(watchdogRef.current);
    };
  }, [instanceId]);

  // 每个组件独占独立 iframe 文档；预热池仅提前加载运行时与 SWC wasm 以命中浏览器缓存，不跨组件共享 realm
  useEffect(() => {
    const slot = slotRef.current;
    if (!slot || error) {
      return undefined;
    }
    const entry = createSandboxFrame({ documentHtml, instanceId });
    activeFrameRef.current = entry;
    bootedRef.current = false;
    slot.appendChild(entry.element);
    setReady(false);
    notifySandboxFrameCreated({ key: poolKey, documentHtml, swcWasmBytes: wasmBytes });
    return () => {
      disposeSandboxFrame(entry);
      if (activeFrameRef.current === entry) {
        activeFrameRef.current = null;
      }
    };
  }, [poolKey, documentHtml, instanceId, frameKey, error]);

  useEffect(() => {
    if (!ready) {
      return undefined;
    }
    const target = activeFrameRef.current?.element.contentWindow;
    if (!target) {
      return undefined;
    }
    setError(null);
    if (!bootedRef.current) {
      bootedRef.current = true;
      target.postMessage(createSandboxMessage(instanceId, SANDBOX_MESSAGE_TYPES.BOOT, { instanceId, swcWasmBytes: wasmBytes }), '*');
    }
    const renderId = ++renderIdRef.current;
    target.postMessage(createSandboxMessage(instanceId, SANDBOX_MESSAGE_TYPES.RENDER, Object.assign({}, payload, { renderId })), '*');
    const sandboxTimeout = Number(timeout ?? sandboxConfig.timeout) || 8000;
    watchdogRef.current = setTimeout(() => {
      if (renderId !== renderIdRef.current) {
        return;
      }
      if (retryRef.current < 1) {
        retryRef.current += 1;
        bootedRef.current = false;
        setReady(false);
        setFrameKey(key => key + 1);
      } else {
        const nextError = new Error(`沙箱渲染超时（${sandboxTimeout}ms）`);
        setError(nextError);
        callbacksRef.current.onError?.(nextError);
      }
    }, sandboxTimeout);
    return () => clearTimeout(watchdogRef.current);
  }, [ready, payload, instanceId, sandboxConfig.timeout, timeout, wasmBytes]);

  const resolvedHeight = typeof height === 'number' ? `${height}px` : height || `${autoHeight || 120}px`;
  useEffect(() => {
    if (activeFrameRef.current?.element) {
      activeFrameRef.current.element.style.height = resolvedHeight;
    }
  }, [resolvedHeight, frameKey]);

  return (
    <div className={style.container}>
      {error ? <ErrorComponent error={error} /> : null}
      {!ready && !error ? (
        <div className={style.loading}>
          <Spin />
        </div>
      ) : null}
      <div ref={slotRef} className={style.host} style={{ height: resolvedHeight, display: error ? 'none' : 'block' }} />
    </div>
  );
};

export default IframeLiveComponentView;
