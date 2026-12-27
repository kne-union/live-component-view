### LiveComponentView

根据编码配置动态编译并渲染 React 组件，默认导出组件已外包一层 `ErrorBoundary`。

#### 属性说明

| 属性名             | 说明                                                                                                                              | 类型                        | 默认值                 |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ---------------------- |
| content            | 组件配置字符串。可为旧版 PlantUML 编码 JSON，或 `LIVEPKG1:` 包装的 `.live` 包                                                     | string                      | -                      |
| pkg                | 已解析的 `.live` 包对象 `{ manifest, files }`                                                                                     | object                      | -                      |
| file               | `.live` 文件的 `File` / `Blob` / `ArrayBuffer`                                                                                    | File \| Blob \| ArrayBuffer | -                      |
| props              | 运行时属性，与配置内 `props` 解析后的默认值合并，同名以本属性为准                                                                 | object                      | -                      |
| libs               | 注入运行环境的库；与默认 libs 及 `preset({ libs })` 合并，同名以本属性为准                                                        | object                      | `{ lodash, dayjs }`    |
| enableSourceLocate | 是否注入源码定位标记（供编辑器预览定位）。普通配置注入 `data-live-line` / `data-live-column`；`.live` 包额外注入 `data-live-file` | boolean                     | false                  |
| mode               | 渲染模式：`normal` 同域直接执行；`iframe` 在不透明源沙箱中隔离执行，保留完整交互                                                  | `'normal' \| 'iframe'`      | normal                 |
| height             | `iframe` 模式固定高度（数字为 px）；不传时按沙箱回传的内容高度自适应                                                              | number \| string            | 自适应                 |
| timeout            | `iframe` 模式单次渲染超时（ms），超时后重建沙箱重试一次，再次超时显示错误                                                         | number                      | preset 配置，默认 8000 |
| css                | `iframe` 模式注入沙箱文档的额外 CSS 文本                                                                                          | string                      | -                      |
| onError            | `iframe` 模式沙箱编译/运行错误回调                                                                                                | function                    | -                      |
| onLocate           | `iframe` 模式源码定位回调（双击带 `data-live-*` 标记的元素或点击错误文件）                                                        | function                    | -                      |

#### iframe 模式部署

`npm run build:lib` 会产出单文件沙箱运行时 `dist/sandbox.js`（内含 React、antd、SWC 编译器与 live-package）。将其复制到站点静态目录（默认路径 `/live-component-sandbox.js`），再通过 `preset` 配置：

```js
import { preset } from '@kne/live-component-view';

preset({
  sandbox: {
    runtimeUrl: '/live-component-sandbox.js',
    // 可选：留空时自动按 runtimeUrl 同目录推导 .wasm，由宿主预取后通过 postMessage 传给沙箱
    swcWasmUrl: '',
    timeout: 8000,
    // 可选：放行运营外链图床域名（包内资源已自动转为 data: URL，无需配置）
    allowedImageOrigins: ['https://cdn.example.com'],
    // 预热 iframe 池：提前加载 6.3MB 运行时与 SWC wasm，size 默认 1，传 false 关闭
    pool: { size: 1 }
    // csp: { 'img-src': 'data: blob: https://cdn.example.com' } // 覆盖默认 CSP 指令
  }
});
```

```jsx
<LiveComponentView content={encoded} mode="iframe" />
```

iframe 使用 `sandbox="allow-scripts"`（不含 `allow-same-origin`）与严格 CSP：宿主 Cookie、localStorage、DOM 完全不可达；CSP 仅放行精确 `runtimeUrl` 脚本与随机 nonce，`img-src` 默认仅 `data: blob:`，外链图需由 `allowedImageOrigins` 显式放行；包清单中的 `libs[].url` 外部脚本与未授权远程模块在沙箱内被禁止。

iframe 模式下仅内置 `lodash`、`dayjs`、`PureGlobal`、`FormInfo` 与可序列化工具库可用（函数型 `libs` 被过滤，不跨不透明源传递函数）；`onLocate` 仅在 `enableSourceLocate` 开启且路径落在当前包文件白名单内时回调。组件用户代码与沙箱运行时共处一个 realm，因此**不得把 token、session 等敏感凭证作为 `props` 传入**，也不能将其视为彻底隔离；通常需要由服务端按内容可信等级强制下发 `mode`，而不是仅由前端切换。

#### iframe 预热池

首次使用 iframe 模式后，宿主会在空闲时于页面离屏位置预热 `sandbox.pool.size`（默认 1，最多 4）个沙箱 iframe：提前加载 `sandbox.js` 并在 `BOOT` 阶段初始化 SWC wasm，使后续组件新建 iframe 时命中浏览器 HTTP 缓存、V8 code cache 与 wasm 模块缓存，摊薄首次渲染成本。

预热 iframe 常驻离屏、不移动 DOM 节点、不承载业务数据，业务组件始终使用独立 iframe 文档，因此**不跨组件共享 JS realm**，安全边界与未开启预热时完全一致。配置变更（如 `runtimeUrl`、`allowedImageOrigins`、`css`）会自动回收旧配置的预热文档；设置 `pool: false` 可完全关闭预热（例如在内存敏感页面）。

#### preset

用法同 `@kne/react-fetch` 的 `preset`，用于全局注入 `libs`（入口调用一次即可）：

```js
import { preset } from '@components/LiveComponentView';
// 或 LiveComponentView.preset({ libs: { lodash, dayjs } })
preset({ libs: { lodash, dayjs, _: lodash } });
```

默认已注入 `lodash` 与 `dayjs`，与编辑器默认工具库一致。组件可不传 `libs`，动态 JSX 和 `.live` 包清单里声明的这两项可直接使用；`preset` 或组件级 `libs` 会覆盖同名键。

#### content 解码结构

解码后对象字段：

| 字段    | 说明                                                                                                       |
| ------- | ---------------------------------------------------------------------------------------------------------- |
| content | 组件 JSX 源码字符串，内部以 `render(...)` 包裹后由 SWC（es2015 + react classic）按需编译                   |
| props   | 参数定义：`{ name: { type, defaultValue } }`，`type` 支持 string、number、boolean、array、object、function |
| scope   | 远程模块映射：`{ 变量名: 'moduleToken' }`，如 `{ FormInfo: 'components-core:FormInfo' }`                   |

`content` 为空或解码失败时展示错误文案；`scope` 模块未加载完成前显示 `Spin`。

使用 `components-core:FormInfo` 时，JSX 须写在 `<FormInfo.Form data={{...}}>` 内（或 `scope` 含 `FormInfo` 且内容出现 `<FormInfo` 时，组件会自动外包一层 `FormInfo.Form`，避免缺少 Form 上下文导致 `useCacheRemove` 报错）。

#### 运行环境内置标识

| 标识             | 说明                                                                  |
| ---------------- | --------------------------------------------------------------------- |
| React            | React 核心                                                            |
| Antd             | antd 全量导出                                                         |
| props            | 合并后的组件属性                                                      |
| assets           | 仅 `.live` 包：`url` / `text` / `json` 读取包内静态资源，路径相对包根 |
| scope 中的变量名 | 远程加载的模块（另含 `PureGlobal`）                                   |

`libs` 中声明的键（如 `lodash`、`dayjs`）会作为额外参数传入编译后的函数，须在 JSX 中按同名使用。

#### props.type 与 defaultValue

| type                              | defaultValue 处理          |
| --------------------------------- | -------------------------- |
| string                            | 原样字符串                 |
| number / boolean / array / object | `JSON.parse(defaultValue)` |
| function                          | 固定为 `() => null`        |

#### 错误处理

编译错误、运行时异常、`JSON.parse(decode(...))` 失败均通过 `ErrorComponent` 展示；`Error` 对象会格式化为 `message` 或 `stack` 文本。

#### `.live` 包预览

传入 `pkg`、`file`，或 `content` 为 `LIVEPKG1:` 字符串时，按 RFC 包格式加载 `manifest.json`、入口表达式、子组件、依赖、样式与 remote，再渲染根组件。`file` 接收 `.live` 文件的 `File`、`Blob` 或 `ArrayBuffer`。包内未写入清单的 JSON、SVG、文本和图片会保留，组件通过 `assets` 读取。

#### 典型用法

- 只读展示：`<LiveComponentView content={encoded} libs={{ lodash, dayjs }} />`
- 覆盖标题：`<LiveComponentView content={encoded} props={{ title: '自定义标题' }} />`
- 预览 `.live` 包：`<LiveComponentView pkg={pkg} />` 或 `<LiveComponentView file={file} />`
- 配置来源：与 `LiveComponentEditor` 输出、`CKEditor` `data-live-component` 属性相同

### LiveComponentView.Fetch

基于 `@kne/react-fetch`：请求内容 url（如 live-components-site 的 `{prefix}/content/{contentShorten}`，`text/plain` 直出配置字符串）后交给 `LiveComponentView` 渲染。

#### 属性说明

| 属性名                                             | 说明                                                                      | 类型     | 默认值              |
| -------------------------------------------------- | ------------------------------------------------------------------------- | -------- | ------------------- |
| url                                                | 内容地址（与 react-fetch 一致）                                           | string   | -                   |
| loader                                             | 自定义加载；存在时优先生效，返回值即为 content 字符串                     | function | -                   |
| libs                                               | 同 LiveComponentView                                                      | object   | `{ lodash, dayjs }` |
| enableSourceLocate                                 | 同 LiveComponentView                                                      | boolean  | false               |
| mode / height / timeout / css / onError / onLocate | 同 LiveComponentView 的 iframe 模式配置                                   | -        | -                   |
| 其他业务字段                                       | 直接作为运行时 props 传入（如 `headline="自定义"`），覆盖配置内同名默认值 | any      | -                   |
| 其他                                               | 透传给 react-fetch（method、cache、loading、error 等）                    | -        | GET                 |

内容接口非 `{code,data}` JSON，组件内已用专用 `transformResponse` 将响应体映射为 fetch 的 `results`。

#### 典型用法

```jsx
<LiveComponentView.Fetch url={contentUrl} libs={{ lodash, dayjs }} />
<LiveComponentView.Fetch url={contentUrl} libs={{ lodash, dayjs }} headline="自定义" />
```
