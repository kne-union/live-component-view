import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { ensureSandboxPoolWarm, disposeSandboxPool, getSandboxPoolKey, getSandboxDocumentOptions, getSandboxPoolStats } from './sandboxPool';
import IframeLiveComponentView from './IframeLiveComponentView';

const { SANDBOX_MESSAGE_TYPES, createSandboxMessage, buildSandboxDocument } = require('../scripts/sandbox-test-protocol');

global.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('@kne/live-package', () => {
  const protocol = require('../scripts/sandbox-test-protocol');
  const ReactModule = require('react');
  return Object.assign({}, protocol, {
    ErrorComponent: ({ error }) => ReactModule.createElement('div', { role: 'alert' }, error.message),
    getLibs: () => ({ lodash: {}, dayjs: {} }),
    getPreset: () => ({
      sandbox: Object.assign({ runtimeUrl: '/live-component-sandbox.js', swcWasmUrl: '', timeout: 1000, csp: {}, src: '', allowedImageOrigins: [] }, global.__sandboxOverrides)
    })
  });
});

jest.mock('antd', () => {
  const ReactModule = require('react');
  return {
    Spin: () => ReactModule.createElement('div', null, 'loading'),
    theme: { useToken: () => ({ token: { colorPrimary: '#1677ff' } }) }
  };
});

jest.mock('@kne/react-intl', () => ({
  useIntl: () => ({ locale: 'zh-CN' }),
  createWithIntlProvider: () => Component => Component
}));
jest.mock('@kne/react-fetch', () => ({ createWithFetch: () => options => options }));

let container;
let root;

const baseOptions = () => getSandboxDocumentOptions({ runtimeUrl: '/live-component-sandbox.js', csp: {}, allowedImageOrigins: [] }, window.location.origin);

const sendReady = iframe => {
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: createSandboxMessage(iframe.name, SANDBOX_MESSAGE_TYPES.READY),
        source: iframe.contentWindow
      })
    );
  });
};

beforeEach(() => {
  disposeSandboxPool();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  disposeSandboxPool();
  global.__sandboxOverrides = undefined;
});

describe('sandbox iframe warm pool', () => {
  test('warms offscreen sandboxed frames up to configured size and boots SWC on READY', () => {
    global.__sandboxOverrides = { pool: { size: 2 } };
    const options = baseOptions();
    const key = getSandboxPoolKey(options);
    expect(ensureSandboxPoolWarm({ key, documentHtml: buildSandboxDocument(options), swcWasmBytes: new Uint8Array([1, 2, 3]) })).toBe(true);
    expect(getSandboxPoolStats().buckets[0].total).toBe(2);
    const frames = Array.from(document.querySelectorAll('body > iframe'));
    expect(frames).toHaveLength(2);
    frames.forEach(frame => {
      expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
      expect(frame.getAttribute('srcdoc')).toContain('Content-Security-Policy');
      expect(frame.style.position).toBe('fixed');
    });
    const messages = [];
    frames[0].contentWindow.postMessage = message => messages.push(message);
    sendReady(frames[0]);
    expect(getSandboxPoolStats().buckets[0].ready).toBe(1);
    expect(messages).toHaveLength(1);
    expect(messages[0].type).toBe(SANDBOX_MESSAGE_TYPES.BOOT);
    expect(messages[0].payload.instanceId).toBe(frames[0].name);
    expect(messages[0].payload.swcWasmBytes).toEqual(new Uint8Array([1, 2, 3]));
  });

  test('keeps warm frames offscreen and renders each component in its own independent iframe', async () => {
    const options = baseOptions();
    ensureSandboxPoolWarm({ key: getSandboxPoolKey(options), documentHtml: buildSandboxDocument(options) });
    const warmFrame = document.querySelector('body > iframe');
    sendReady(warmFrame);

    const received = [];
    await act(async () => {
      root.render(<IframeLiveComponentView content="<div>{props.title}</div>" props={{ title: 'Warm' }} />);
    });
    const iframe = container.querySelector('iframe');
    expect(iframe).not.toBe(warmFrame);
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts');
    expect(iframe.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(document.body.contains(warmFrame)).toBe(true);
    expect(warmFrame.style.position).toBe('fixed');

    iframe.contentWindow.postMessage = message => received.push(message);
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: createSandboxMessage(iframe.name, SANDBOX_MESSAGE_TYPES.READY),
          source: iframe.contentWindow
        })
      );
    });
    expect(received.map(item => item.type)).toEqual([SANDBOX_MESSAGE_TYPES.BOOT, SANDBOX_MESSAGE_TYPES.RENDER]);
    expect(received[0].payload.instanceId).toBe(iframe.name);
    expect(received[1].payload.props).toEqual({ title: 'Warm' });
  });

  test('keeps warm pool alive after component mounts', async () => {
    await act(async () => {
      root.render(<IframeLiveComponentView content="<div />" />);
    });
    expect(container.querySelector('iframe')).not.toBeNull();
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20));
    });
    expect(getSandboxPoolStats().pooled).toBe(1);
    expect(document.querySelectorAll('body > iframe')).toHaveLength(1);
  });

  test('does not create warm frames when pool is disabled', async () => {
    global.__sandboxOverrides = { pool: false };
    await act(async () => {
      root.render(<IframeLiveComponentView content="<div />" />);
    });
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20));
    });
    expect(container.querySelector('iframe')).not.toBeNull();
    expect(getSandboxPoolStats().pooled).toBe(0);
    expect(document.querySelectorAll('body > iframe')).toHaveLength(0);
  });

  test('replaces stale warm frames when document options change', () => {
    const oldOptions = baseOptions();
    const oldKey = getSandboxPoolKey(oldOptions);
    const oldFrame = (() => {
      ensureSandboxPoolWarm({ key: oldKey, documentHtml: buildSandboxDocument(oldOptions) });
      return document.querySelector('body > iframe');
    })();
    const newOptions = Object.assign({}, oldOptions, { allowedImageOrigins: ['https://cdn.example.com'] });
    ensureSandboxPoolWarm({ key: getSandboxPoolKey(newOptions), documentHtml: buildSandboxDocument(newOptions) });
    expect(document.body.contains(oldFrame)).toBe(false);
    expect(document.querySelectorAll('body > iframe')).toHaveLength(1);
    expect(document.querySelector('body > iframe').getAttribute('srcdoc')).toContain('https://cdn.example.com');
  });
});
