import React, { useCallback, useEffect, useMemo, memo, useRef, useState } from 'react';
import { createWithFetch } from '@kne/react-fetch';
import transform from 'lodash/transform';
import omit from 'lodash/omit';
import * as Antd from 'antd';
import { Flex, Spin } from 'antd';
import { useIntl } from '@kne/react-intl';
import withLocale from './withLocale';
import {
  LivePackageView,
  ErrorComponent,
  parseLivePackage,
  decodeLiveComponentConfig,
  compileJsx,
  preset,
  getLibs,
  resolveModule,
  ErrorBoundary,
  createPreviewMarker,
  createSafeAsyncBindings,
  createSafePromise,
  createSafeReact,
  getErrorText,
  normalizeError,
  usePreviewErrorTrap
} from '@kne/live-package';
import IframeLiveComponentView from './IframeLiveComponentView';

export { preset, getLibs };

const RENDER_WRAP_PREFIX = 'render(';
const FORM_INFO_SCOPE_TOKEN = 'components-core:FormInfo';
const PREVIEW_RESERVED_PARAMS = ['React', 'render', 'props', 'Antd'];

/** FormInfo 字段/列表依赖 Form 上下文，LiveComponentView 独立渲染时需外包 FormInfo.Form */
const ensureFormInfoFormWrapper = (jsxContent, scope = {}) => {
  const text = (jsxContent || '').trim();

  if (!text) {
    return { content: text, lineOffset: 0 };
  }

  const usesFormInfo = Object.values(scope).includes(FORM_INFO_SCOPE_TOKEN) || /<FormInfo[\s.>/]/.test(text);

  if (!usesFormInfo || /<FormInfo\.Form[\s>]/.test(text)) {
    return { content: text, lineOffset: 0 };
  }

  return {
    content: `<FormInfo.Form data={{}}>\n${text}\n</FormInfo.Form>`,
    lineOffset: 1
  };
};

const LiveComponent = ({ children, props, libs = {}, enableSourceLocate = false }) => {
  const [moduleError, setModuleError] = useState(null);
  const [compileError, setCompileError] = useState(null);
  const [runtimeError, setRuntimeError] = useState(null);
  const [renderJsx, setRenderJsx] = useState(null);
  const [compiledCode, setCompiledCode] = useState(null);
  const [resolvedModules, setResolvedModules] = useState(null);
  const markerRef = useRef(null);
  if (!markerRef.current) {
    markerRef.current = createPreviewMarker('live-component-view');
  }
  const marker = markerRef.current;

  const handleRuntimeError = useCallback(error => {
    setRuntimeError(normalizeError(error));
  }, []);

  usePreviewErrorTrap(marker, handleRuntimeError);

  const safeRuntimeBindings = useMemo(() => Object.assign({ Promise: createSafePromise(marker) }, createSafeAsyncBindings(handleRuntimeError)), [marker, handleRuntimeError]);

  const { content, modules = [], moduleNames = [], lineOffset = 0 } = children;
  const moduleNamesKey = moduleNames.join('\0');
  const modulesKey = modules.join('\0');

  useEffect(() => {
    let cancelled = false;
    setModuleError(null);
    if (!modules.length) {
      setResolvedModules([]);
      return () => {};
    }
    let request;
    try {
      request = Promise.all(modules.map(token => resolveModule(token)));
    } catch (e) {
      setResolvedModules([]);
      setModuleError(normalizeError(e));
      return () => {};
    }
    request
      .then(list => {
        if (!cancelled) {
          setResolvedModules(list);
          setModuleError(null);
        }
      })
      .catch(err => {
        if (!cancelled) {
          setResolvedModules([]);
          setModuleError(normalizeError(err));
        }
      });
    return () => {
      cancelled = true;
    };
    // modulesKey 已编码 modules 内容
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modulesKey]);

  const scope = useMemo(
    () =>
      transform(
        resolvedModules || [],
        (result, module, index) => {
          result[moduleNames[index]] = module;
        },
        {}
      ),
    // moduleNamesKey 已编码 moduleNames 内容
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [resolvedModules, moduleNamesKey]
  );

  // 按值签名，确保 libs 值更新但键名不变时也能触发重新渲染
  const libsKey = useMemo(() => {
    try {
      return JSON.stringify(libs || {}, (_, value) => (typeof value === 'function' ? `fn:${value.name || 'anonymous'}` : value));
    } catch {
      return Object.keys(libs || {}).sort().join('\0');
    }
  }, [libs]);
  const libKeys = useMemo(() => Object.keys(libs || {}).sort(), [libsKey]);
  const libValues = useMemo(
    () => libKeys.map(key => libs[key]),
    // libsKey 为 libs 值的稳定签名，避免 libs 引用每轮变化导致重复计算
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [libsKey]
  );
  const propsKey = JSON.stringify(props);

  // 拆分 useEffect: 1) 编译代码 (content 变化时)
  useEffect(() => {
    let cancelled = false;
    setCompileError(null);
    setRuntimeError(null);
    if (!content) {
      setCompiledCode(null);
      return;
    }

    let compileTask;
    try {
      compileTask = compileJsx(`${RENDER_WRAP_PREFIX}${content});`, {
        enableSourceLocate,
        lineOffset,
        wrapPrefix: RENDER_WRAP_PREFIX,
        // 降到 es2016 使 async 走注入的 SafePromise，原始值拒绝可被错误陷阱归属并隔离
        target: 'es2016'
      });
    } catch (e) {
      setCompileError(normalizeError(e));
      setCompiledCode(null);
      return;
    }

    Promise.resolve(compileTask)
      .then(result => {
        if (cancelled) {
          return;
        }
        setCompileError(null);
        setCompiledCode(result.code);
      })
      .catch(e => {
        if (cancelled) {
          return;
        }
        setCompileError(normalizeError(e));
        setCompiledCode(null);
      });

    return () => {
      cancelled = true;
    };
  }, [content, lineOffset, enableSourceLocate]);

  // 拆分 useEffect: 2) 渲染组件 (scope/moduleNames/libs 变化时，不需要重新编译)
  useEffect(() => {
    if (!compiledCode || moduleError) {
      setRenderJsx(null);
      return;
    }

    try {
      setRuntimeError(null);
      const safeReact = createSafeReact(React, handleRuntimeError);
      const seenParams = new Set(PREVIEW_RESERVED_PARAMS.concat(Object.keys(safeRuntimeBindings)));
      const extraLibKeys = [];
      const extraModuleNames = [];
      libKeys.forEach(key => {
        if (!seenParams.has(key)) {
          seenParams.add(key);
          extraLibKeys.push(key);
        }
      });
      moduleNames.forEach(name => {
        if (!seenParams.has(name)) {
          seenParams.add(name);
          extraModuleNames.push(name);
        }
      });
      const extraLibValues = extraLibKeys.map(key => libs[key]);
      const extraModuleValues = extraModuleNames.map(name => scope[name]);
      const safeKeys = Object.keys(safeRuntimeBindings);
      // eslint-disable-next-line no-new-func
      const runnerFunction = new Function('React', 'render', 'props', 'Antd', ...extraLibKeys, ...extraModuleNames, ...safeKeys, `${compiledCode}\n//# sourceURL=${marker}`);
      runnerFunction(safeReact, jsx => setRenderJsx(jsx), props, Antd, ...extraLibValues, ...extraModuleValues, ...safeKeys.map(key => safeRuntimeBindings[key]));
    } catch (e) {
      setRuntimeError(normalizeError(e));
      setRenderJsx(null);
    }
    // propsKey / libsKey 为序列化签名，避免 props、libs 引用变化导致重复执行
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compiledCode, scope, moduleNamesKey, propsKey, libsKey, libValues, marker, handleRuntimeError, moduleError]);

  const displayError = moduleError || compileError || runtimeError;
  const blockedByLoadError = !!(moduleError || compileError);

  return (
    <Flex vertical>
      <ErrorBoundary resetKey={content} errorComponent={ErrorComponent}>
        {blockedByLoadError ? null : resolvedModules ? renderJsx : <Spin />}
      </ErrorBoundary>
      {displayError && (
        <ErrorBoundary resetKey={displayError} errorComponent={ErrorComponent}>
          <ErrorComponent error={displayError} />
        </ErrorBoundary>
      )}
    </Flex>
  );
};

/** 将配置中的 prop 定义解析为运行时值 */
const resolvePropValue = (type, defaultValue) => {
  if (type === 'function') {
    return () => null;
  }
  if (['array', 'object', 'boolean', 'number'].includes(type)) {
    try {
      return JSON.parse(defaultValue);
    } catch {
      return defaultValue;
    }
  }
  return defaultValue;
};

const isLivePackageContent = value => {
  if (!value) {
    return false;
  }
  if (typeof value !== 'string') {
    return true;
  }
  const text = value.trim();
  return text.startsWith('LIVEPKG1:') || (text.startsWith('{') && text.includes('"manifest"') && text.includes('"files"'));
};

const LegacyLiveComponentView = withLocale(({ content: inputStr, props: componentProps, libs, enableSourceLocate = false }) => {
  const { formatMessage, locale } = useIntl();
  const { content, lineOffset, props, scope, error } = useMemo(() => {
    try {
      if (!inputStr) {
        return { content: '', lineOffset: 0, scope: {}, props: {}, error: null };
      }

      const parsed = decodeLiveComponentConfig(inputStr);
      if (!parsed) {
        return { content: '', lineOffset: 0, scope: {}, props: {}, error: formatMessage({ id: 'ParseError' }) };
      }

      const resolvedScope = parsed.scope;
      const wrapped = ensureFormInfoFormWrapper(parsed.content, resolvedScope);

      return {
        content: wrapped.content,
        lineOffset: wrapped.lineOffset,
        scope: resolvedScope,
        props: transform(
          parsed.props || {},
          (result, value, name) => {
            if (value && typeof value === 'object' && value.type) {
              result[name] = resolvePropValue(value.type, value.defaultValue);
            }
          },
          {}
        ),
        error: null
      };
    } catch (e) {
      return { content: '', lineOffset: 0, scope: {}, props: {}, error: getErrorText(e) || formatMessage({ id: 'ParseError' }) };
    }
    // locale 切换时需刷新解析错误文案；勿将 formatMessage 放入依赖（引用每轮会变）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inputStr, locale]);

  const targetProps = useMemo(() => {
    return Object.assign({}, props, componentProps);
  }, [componentProps, props]);

  const targetLibs = useMemo(() => {
    try {
      return Object.assign({}, getLibs(), libs);
    } catch (e) {
      return {};
    }
  }, [libs]);

  const scopeKeysKey = Object.keys(scope).sort().join('\0');
  const scopeModuleNames = useMemo(() => (scopeKeysKey ? scopeKeysKey.split('\0') : []), [scopeKeysKey]);
  const runtimeModuleNames = useMemo(() => ['PureGlobal'].concat(scopeModuleNames), [scopeModuleNames]);

  const children = useMemo(
    () => ({
      content,
      modules: ['components-core:Global@PureGlobal'].concat(scopeModuleNames.map(name => scope[name])),
      moduleNames: runtimeModuleNames,
      lineOffset
    }),
    [scope, scopeModuleNames, content, runtimeModuleNames, lineOffset]
  );

  if (error) {
    return <ErrorComponent error={error} />;
  }

  return <LiveComponent props={targetProps} libs={targetLibs} children={children} enableSourceLocate={enableSourceLocate} />;
});

const LiveComponentViewInner = ({ propBag }) => {
  const props = propBag || {};
  if (props.pkg || props.file || isLivePackageContent(props.content)) {
    return <LivePackageView pkg={props.pkg} file={props.file} content={props.content} props={props.props} libs={props.libs} enableSourceLocate={props.enableSourceLocate} />;
  }
  return <LegacyLiveComponentView content={props.content} props={props.props} libs={props.libs} enableSourceLocate={props.enableSourceLocate} />;
};

const LiveComponentView = ({ mode = 'normal', ...props }) => {
  if (mode === 'iframe') {
    return <IframeLiveComponentView {...props} />;
  }
  return <LiveComponentViewInner propBag={props} />;
};

const getResetKey = propBag => {
  try {
    if (!propBag) {
      return '';
    }
    if (propBag.pkg != null) {
      return propBag.pkg;
    }
    if (propBag.file != null) {
      return propBag.file;
    }
    return propBag.content;
  } catch (e) {
    return '';
  }
};

const LiveComponentsViewCatch = memo(propBag => {
  const resetKey = getResetKey(propBag);
  return (
    <ErrorBoundary resetKey={resetKey} errorComponent={ErrorComponent}>
      <LiveComponentView {...propBag} />
    </ErrorBoundary>
  );
});

/** 内容短链等接口直出 text/plain（或字符串），需适配 react-fetch 的 code/results 约定 */
const transformContentResponse = response => {
  if (!response || typeof response !== 'object') {
    return { data: { code: 500, msg: '加载内容失败', results: '' } };
  }
  const status = response.status;
  const ok = status === 200 || status === undefined;
  const body = response.data;
  let content = '';
  try {
    content = typeof body === 'string' ? body : body && typeof body === 'object' && typeof body.data === 'string' ? body.data : body == null ? '' : String(body);
  } catch (e) {
    content = '';
  }

  return {
    data: {
      code: ok ? 200 : status || 500,
      msg: ok ? '' : (body && body.msg) || '加载内容失败',
      results: content
    }
  };
};

const FETCH_RESULT_KEYS = ['data', 'fetchProps', 'isComplete', 'refresh', 'reload', 'setData', 'loadMore', 'send', 'requestParams'];

/**
 * 通过内容 url（如 `{prefix}/content/{contentShorten}`）拉取配置后渲染。
 * libs / enableSourceLocate 同 LiveComponentView；其余业务字段（如 headline）直接作为 props 传入。
 */
const LiveComponentViewFetch = createWithFetch({
  method: 'GET',
  transformResponse: transformContentResponse
})(props => {
  const { data, libs, enableSourceLocate, props: componentProps, mode, height, css, timeout, onError, onLocate, ...rest } = props;
  const runtimeProps = Object.assign({}, omit(rest, FETCH_RESULT_KEYS), componentProps);
  return <LiveComponentsViewCatch content={data} libs={libs} enableSourceLocate={enableSourceLocate} props={runtimeProps} mode={mode} height={height} css={css} timeout={timeout} onError={onError} onLocate={onLocate} />;
});

LiveComponentsViewCatch.Fetch = LiveComponentViewFetch;
LiveComponentsViewCatch.preset = preset;
LiveComponentsViewCatch.parseLivePackage = parseLivePackage;

export default LiveComponentsViewCatch;
