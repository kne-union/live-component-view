动态 React 组件渲染器：解析 `LiveComponentEditor` 导出的 `content` 配置，经 SWC 按需转译后在运行环境中执行 JSX，用于内容预览、文档演示及 CKEditor 交互组件阅读态。

### 主要特性

- **配置驱动**：`content` 为 PlantUML 编码的 JSON，含组件源码、`props` 默认值、`scope` 远程模块
- **`.live` 包预览**：支持解析 RFC 规定的 `.live` ZIP / 解压包，按清单加载入口、子组件、样式与 remote，并通过 `assets` 读取包内 JSON、SVG 和图片
- **远程拉取**：`LiveComponentView.Fetch` 通过内容 url（或 loader）拉取配置后渲染
- **全局 libs**：默认注入 `lodash` 与 `dayjs`，也可通过 `preset({ libs })` 继续补充工具库（同 react-fetch）
- **运行时注入**：支持通过 `props` 覆盖配置内默认值；通过 `libs` 覆盖或追加库名与实例
- **模块解析**：`scope` 中的 `PureGlobal`、`components-core:FormInfo` 等内置 token 由本地 npm 包提供；其余 token 通过 `preset({ loadModule })` 注入加载器
- **错误隔离**：编译/运行错误与 `ErrorBoundary` 统一展示可读堆栈，避免 `[object Error]`
- **iframe 沙箱模式**：`mode="iframe"` 在不透明源 iframe 内运行组件，保留交互并隔离宿主 DOM、Cookie 与本地存储；组件代码与沙箱运行时同处一个 realm，仅限白名单内置库与可序列化工具库，敏感凭证不得作为 props 传入
- **iframe 预热池**：离屏常驻预热 iframe 提前加载运行时与 SWC wasm，组件仍各自独占独立 iframe 文档，安全边界不变
- **与编辑器配套**：与 `LiveComponentEditor` 编辑、`CKEditor` `insertLiveComponent` 插入链路一致

### 使用场景

- 富文本中 `section.ck-live-component` 区块的阅读态渲染
- 组件文档站、运营后台预览可配置表单/卡片
- 在线搭建平台将用户保存的配置直接展示
