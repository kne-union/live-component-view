import React, { Component, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ConfigProvider } from 'antd';
import { LivePackageView, decodeLiveComponentConfig, ensureFormInfoFormWrapper, packageFromLegacyConfig, preset, getLibs, ensureSwcReady, SANDBOX_MESSAGE_TYPES, createSandboxMessage, isSandboxMessage } from '@kne/live-package';
import withLocale from '../withLocale';
import style from './sandbox.module.scss';

const rootContainer = document.getElementById('live-sandbox-root');
let instanceId = window.name || rootContainer?.getAttribute('data-instance-id') || '';
const parentWindow = window.parent;

preset({ sandboxMode: true, loadModule: null });

const post = (type, payload = {}) => {
  if (parentWindow && parentWindow !== window) {
    parentWindow.postMessage(createSandboxMessage(instanceId, type, payload), '*');
  }
};

class SandboxErrorBoundary extends Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error) {
    this.props.onError?.(error);
  }

  componentDidUpdate(prevProps) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  render() {
    return this.state.error ? null : this.props.children;
  }
}

const toBytes = value => {
  if (!value) {
    return undefined;
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (Object.prototype.toString.call(value) === '[object ArrayBuffer]') {
    return new Uint8Array(value);
  }
  return undefined;
};

/** 旧版编码配置先转为 .live 包，统一走 LivePackageView 渲染链路 */
const toPackageInput = payload => {
  if (payload.pkg || payload.file || payload.isPackage) {
    return { pkg: payload.pkg, file: payload.file, content: payload.content };
  }
  const parsed = decodeLiveComponentConfig(payload.content);
  if (!parsed) {
    throw new Error('无法解析 Live 组件配置');
  }
  const wrapped = ensureFormInfoFormWrapper(parsed.content, parsed.scope);
  return {
    pkg: packageFromLegacyConfig(Object.assign({}, parsed, { content: wrapped.content }), getLibs())
  };
};

const readLocateTarget = event => {
  const target = event.target?.closest?.('[data-live-line]');
  if (!target) {
    return null;
  }
  return {
    file: target.getAttribute('data-live-file') || '',
    line: Number(target.getAttribute('data-live-line')),
    column: Number(target.getAttribute('data-live-column'))
  };
};

const SandboxApp = withLocale(({ payload, onError, onRendered, onLocate }) => {
  const rootRef = useRef(null);
  const [input, setInput] = useState(null);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      try {
        const next = toPackageInput(payload);
        if (!cancelled) {
          setInput(next);
        }
      } catch (error) {
        if (!cancelled) {
          onError?.(error);
        }
      }
    };
    run();
    return () => {
      cancelled = true;
    };
  }, [payload]);

  useEffect(() => {
    const node = rootRef.current;
    if (!node) {
      return undefined;
    }
    const reportHeight = () => {
      onRendered?.(Math.ceil(node.getBoundingClientRect().height));
    };
    reportHeight();
    if (typeof ResizeObserver === 'undefined') {
      return undefined;
    }
    const observer = new ResizeObserver(reportHeight);
    observer.observe(node);
    return () => observer.disconnect();
  }, [input, onRendered]);

  const handleLocate = event => {
    const target = readLocateTarget(event);
    if (target) {
      onLocate?.(target);
    }
  };

  return (
    <ConfigProvider theme={payload?.themeToken ? { token: payload.themeToken } : undefined}>
      <div ref={rootRef} className={style['sandbox-root']} onDoubleClick={payload?.enableSourceLocate ? handleLocate : undefined}>
        <SandboxErrorBoundary resetKey={payload?.resetKey} onError={onError}>
          {input ? (
            <LivePackageView
              pkg={input.pkg}
              file={input.file}
              content={input.content}
              props={payload?.props}
              libs={payload?.libs}
              enableSourceLocate={!!payload?.enableSourceLocate}
              onOpenFile={file => onLocate?.({ file })}
              onRendered={() => onRendered?.(Math.ceil(rootRef.current?.getBoundingClientRect().height || 0))}
            />
          ) : null}
        </SandboxErrorBoundary>
      </div>
    </ConfigProvider>
  );
});

const root = createRoot(rootContainer);
let currentRenderId = 0;

const renderPayload = async payload => {
  const renderId = ++currentRenderId;
  const emit = (type, data) => {
    if (renderId === currentRenderId) {
      post(type, Object.assign({ renderId }, data));
    }
  };
  try {
    await ensureSwcReady(toBytes(payload?.swcWasmBytes));
  } catch (error) {
    emit(SANDBOX_MESSAGE_TYPES.ERROR, { message: error.message || String(error), stack: error.stack });
    return;
  }
  root.render(
    <SandboxApp
      key={renderId}
      locale={payload?.locale}
      payload={payload}
      onError={error => emit(SANDBOX_MESSAGE_TYPES.ERROR, { message: error.message || String(error), stack: error.stack })}
      onRendered={height => emit(SANDBOX_MESSAGE_TYPES.RENDERED, { height })}
      onLocate={target => emit(SANDBOX_MESSAGE_TYPES.LOCATE, target)}
    />
  );
};

window.addEventListener('message', event => {
  // BOOT 允许宿主为预热 iframe 分配正式 instanceId，因此先校验来源与通道，再按最新 instanceId 校验信封
  if (!isSandboxMessage(event, parentWindow)) {
    return;
  }
  const { type, payload } = event.data;
  if (type === SANDBOX_MESSAGE_TYPES.BOOT && typeof payload?.instanceId === 'string' && payload.instanceId) {
    instanceId = payload.instanceId;
  }
  if (!instanceId || event.data.instanceId !== instanceId) {
    return;
  }
  if (type === SANDBOX_MESSAGE_TYPES.BOOT) {
    ensureSwcReady(toBytes(payload?.swcWasmBytes)).catch(error => {
      post(SANDBOX_MESSAGE_TYPES.ERROR, { message: error.message || String(error), stack: error.stack });
    });
    return;
  }
  if (type === SANDBOX_MESSAGE_TYPES.RENDER) {
    renderPayload(payload);
  }
});

post(SANDBOX_MESSAGE_TYPES.READY);
