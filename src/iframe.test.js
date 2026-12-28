import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import IframeLiveComponentView from './IframeLiveComponentView';
import LiveComponentView from './index';

const { SANDBOX_MESSAGE_TYPES, createSandboxMessage } = require('../scripts/sandbox-test-protocol');

global.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('@kne/live-package', () => {
  const protocol = require('../scripts/sandbox-test-protocol');
  const ReactModule = require('react');
  return Object.assign({}, protocol, {
    ErrorComponent: ({ error }) => ReactModule.createElement('div', { role: 'alert' }, error.message),
    ErrorBoundary: ({ children }) => children,
    getErrorText: error => (error && error.message) || String(error || ''),
    getLibs: () => ({ lodash: {}, dayjs: {} }),
    getPreset: () => ({
      sandbox: Object.assign({ runtimeUrl: '/live-component-sandbox.js', swcWasmUrl: '', timeout: 1000, csp: {}, src: '', allowedImageOrigins: [] }, global.__sandboxOverrides)
    }),
    parseLivePackage: jest.fn(),
    decodeLiveComponentConfig: jest.fn(),
    ensureFormInfoFormWrapper: jest.fn(),
    compileJsx: jest.fn(),
    resolveModule: jest.fn(),
    LivePackageView: () => null
  });
});

jest.mock('antd', () => {
  const ReactModule = require('react');
  return {
    Spin: () => ReactModule.createElement('div', null, 'loading'),
    Flex: ({ children }) => ReactModule.createElement('div', null, children),
    theme: { useToken: () => ({ token: { colorPrimary: '#1677ff', borderRadius: 6 } }) }
  };
});

jest.mock('@kne/react-intl', () => ({
  useIntl: () => ({ locale: 'zh-CN' }),
  createWithIntlProvider: () => Component => Component
}));
jest.mock('@kne/react-fetch', () => ({ createWithFetch: () => options => options }));

let container;
let root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  global.__sandboxOverrides = undefined;
});

const postFromIframe = (iframe, instanceId, type, payload = {}) => {
  const event = new MessageEvent('message', {
    data: createSandboxMessage(instanceId, type, payload),
    source: iframe.contentWindow
  });
  act(() => {
    window.dispatchEvent(event);
  });
};

const getIframe = () => container.querySelector('iframe');

describe('IframeLiveComponentView', () => {
  test('renders strictly sandboxed iframe with CSP srcdoc', async () => {
    await act(async () => {
      root.render(<IframeLiveComponentView content="<div>hello</div>" />);
    });
    const iframe = getIframe();
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts');
    expect(iframe.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(iframe.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(iframe.getAttribute('srcdoc')).toContain('Content-Security-Policy');
    expect(iframe.getAttribute('srcdoc')).toContain('/live-component-sandbox.js');
  });

  test('sends boot and render payload with serializable props/libs after ready', async () => {
    const received = [];
    await act(async () => {
      root.render(<IframeLiveComponentView content="<div>{props.title}</div>" props={{ title: 'A' }} libs={{ lodash: {}, extra: { a: 1 }, fn: () => {} }} enableSourceLocate />);
    });
    const iframe = getIframe();
    iframe.contentWindow.postMessage = message => received.push(message);
    postFromIframe(iframe, iframe.name, SANDBOX_MESSAGE_TYPES.READY);

    expect(received.map(item => item.type)).toEqual([SANDBOX_MESSAGE_TYPES.BOOT, SANDBOX_MESSAGE_TYPES.RENDER]);
    const render = received[1];
    expect(render.payload.props).toEqual({ title: 'A' });
    expect(render.payload.libs).toEqual({ extra: { a: 1 } });
    expect(render.payload.enableSourceLocate).toBe(true);
    expect(render.payload.locale).toBe('zh-CN');
    expect(render.payload.themeToken).toEqual({ colorPrimary: '#1677ff', borderRadius: 6 });
  });

  test('updates height on rendered/height messages and ignores spoofed messages', async () => {
    await act(async () => {
      root.render(<IframeLiveComponentView content="<div />" />);
    });
    const iframe = getIframe();
    const postSpy = jest.fn();
    iframe.contentWindow.postMessage = postSpy;
    postFromIframe(iframe, iframe.name, SANDBOX_MESSAGE_TYPES.READY);

    postFromIframe(iframe, 'wrong-instance', SANDBOX_MESSAGE_TYPES.RENDERED, { height: 999 });
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: createSandboxMessage(iframe.name, SANDBOX_MESSAGE_TYPES.RENDERED, { height: 999 }),
          source: { id: 'other' }
        })
      );
    });
    expect(iframe.style.height).toBe('120px');

    postFromIframe(iframe, iframe.name, SANDBOX_MESSAGE_TYPES.RENDERED, { height: 240 });
    expect(iframe.style.height).toBe('240px');
    postFromIframe(iframe, iframe.name, SANDBOX_MESSAGE_TYPES.HEIGHT, { height: 310 });
    expect(iframe.style.height).toBe('310px');
  });

  test('shows error and calls onError on sandbox error message', async () => {
    const onError = jest.fn();
    await act(async () => {
      root.render(<IframeLiveComponentView content="<div />" onError={onError} />);
    });
    const iframe = getIframe();
    postFromIframe(iframe, iframe.name, SANDBOX_MESSAGE_TYPES.ERROR, { message: '编译失败' });
    expect(onError).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('编译失败');
  });

  test('forwards locate messages only when enabled and inside package whitelist', async () => {
    const onLocate = jest.fn();
    await act(async () => {
      root.render(<IframeLiveComponentView content="<div />" pkg={{ manifest: { name: 'Demo' }, files: { 'src/index.jsx': '<div />' } }} enableSourceLocate onLocate={onLocate} />);
    });
    const iframe = getIframe();
    postFromIframe(iframe, iframe.name, SANDBOX_MESSAGE_TYPES.LOCATE, { file: '../secret.txt', line: 1, column: 1 });
    postFromIframe(iframe, iframe.name, SANDBOX_MESSAGE_TYPES.LOCATE, { file: '/etc/passwd', line: 1, column: 1 });
    expect(onLocate).not.toHaveBeenCalled();
    postFromIframe(iframe, iframe.name, SANDBOX_MESSAGE_TYPES.LOCATE, {
      file: 'src/index.jsx',
      line: 3,
      column: 2
    });
    expect(onLocate).toHaveBeenCalledWith({ file: 'src/index.jsx', line: 3, column: 2 });
  });

  test('drops locate messages when enableSourceLocate is false', async () => {
    const onLocate = jest.fn();
    await act(async () => {
      root.render(<IframeLiveComponentView content="<div />" onLocate={onLocate} />);
    });
    const iframe = getIframe();
    postFromIframe(iframe, iframe.name, SANDBOX_MESSAGE_TYPES.LOCATE, { file: 'src/index.jsx', line: 3, column: 2 });
    expect(onLocate).not.toHaveBeenCalled();
  });

  test('applies allowedImageOrigins whitelist to srcdoc CSP', async () => {
    global.__sandboxOverrides = { allowedImageOrigins: ['https://cdn.example.com/images/a.png'] };
    await act(async () => {
      root.render(<IframeLiveComponentView content="<div />" />);
    });
    expect(getIframe().getAttribute('srcdoc')).toContain('img-src data: blob: https://cdn.example.com');
  });

  test('prefetches swc wasm next to runtimeUrl when swcWasmUrl is empty', async () => {
    global.__sandboxOverrides = { runtimeUrl: '/custom-runtime.js', swcWasmUrl: '' };
    const originalFetch = global.fetch;
    const fetchSpy = jest.fn().mockResolvedValue({ ok: false });
    global.fetch = fetchSpy;
    try {
      await act(async () => {
        root.render(<IframeLiveComponentView content="<div />" />);
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(fetchSpy).toHaveBeenCalledWith('/custom-runtime.wasm');
    } finally {
      global.fetch = originalFetch;
    }
  });

  test('retries once on timeout and reports error after second timeout', async () => {
    const onError = jest.fn();
    await act(async () => {
      root.render(<IframeLiveComponentView content="<div />" timeout={30} onError={onError} />);
    });
    const iframe = getIframe();
    postFromIframe(iframe, iframe.name, SANDBOX_MESSAGE_TYPES.READY);
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 70));
    });
    expect(getIframe()).not.toBe(iframe);
    const nextIframe = getIframe();
    postFromIframe(nextIframe, nextIframe.name, SANDBOX_MESSAGE_TYPES.READY);
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 70));
    });
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][0].message).toContain('沙箱渲染超时');
    expect(container.textContent).toContain('沙箱渲染超时');
  });
});

describe('LiveComponentView mode routing', () => {
  test('routes iframe mode and keeps normal mode untouched', async () => {
    await act(async () => {
      root.render(<LiveComponentView mode="iframe" content="<div>hello</div>" />);
    });
    expect(getIframe()).not.toBeNull();
    await act(async () => {
      root.render(<LiveComponentView mode="normal" content="<div>hello</div>" />);
    });
    expect(getIframe()).toBeNull();
  });

  test('passes mode through LiveComponentView.Fetch without leaking into runtime props', async () => {
    const sent = [];
    const Fetch = LiveComponentView.Fetch;
    // createWithFetch 在当前 mock 下直接返回渲染函数，需注入 data 模拟 fetch 结果
    await act(async () => {
      root.render(<Fetch data="<div>hello</div>" mode="iframe" height={260} headline="标题" />);
    });
    const iframe = getIframe();
    expect(iframe).not.toBeNull();
    iframe.contentWindow.postMessage = message => sent.push(message);
    postFromIframe(iframe, iframe.name, SANDBOX_MESSAGE_TYPES.READY);
    const render = sent.find(item => item.type === SANDBOX_MESSAGE_TYPES.RENDER);
    expect(render.payload.props).toEqual({ headline: '标题' });
    expect(iframe.style.height).toBe('260px');
  });
});
