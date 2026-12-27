const fs = require('fs');
const path = require('path');
const microbundle = require('@kne/microbundle');
const { rollup } = require('rollup');

const root = path.resolve(__dirname, '..');
const tmpDir = path.join(root, 'dist', '.sandbox-tmp');
const entryFile = path.join(tmpDir, 'sandbox-entry.js');
const outFile = path.join(root, 'dist', 'sandbox.js');

const main = async () => {
  // 第一步：由 microbundle 处理 JSX、CSS Modules 与依赖解析，产出 ESM 及动态导入分片
  await microbundle({
    cwd: root,
    entries: ['src/sandbox/index.js'],
    output: entryFile,
    format: 'esm',
    name: 'LiveComponentSandbox',
    external: 'none',
    compress: true,
    sourcemap: false,
    css: 'inline',
    pkgMain: false,
    jsx: 'React.createElement',
    jsxFragment: 'React.Fragment',
    alias: [`react-dom/client=${path.join(root, 'node_modules/react-dom/client.js')}`, `react-dom=${path.join(root, 'node_modules/react-dom')}`, `react=${path.join(root, 'node_modules/react')}`].join(',')
  });

  // 第二步：内联 @swc/wasm-web / sass 动态分片，产出单文件 IIFE 供沙箱 iframe 直接加载
  const bundle = await rollup({
    input: entryFile,
    plugins: [
      {
        name: 'sandbox-define',
        renderChunk(code) {
          return code.replace(/process\.env\.NODE_ENV/g, JSON.stringify('production'));
        }
      }
    ],
    onwarn: warning => {
      if (warning.code !== 'THIS_IS_UNDEFINED' && warning.code !== 'CIRCULAR_DEPENDENCY') {
        console.warn(warning.message);
      }
    }
  });
  await bundle.write({
    format: 'iife',
    name: 'LiveComponentSandbox',
    inlineDynamicImports: true,
    file: outFile,
    intro: 'var process = { env: { NODE_ENV: "production" } };'
  });
  await bundle.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });

  const examplePublic = path.join(root, 'example', 'public');
  if (fs.existsSync(examplePublic)) {
    fs.copyFileSync(outFile, path.join(examplePublic, 'live-component-sandbox.js'));
    const wasmCandidates = [
      ['node_modules', '@swc', 'wasm-web', 'wasm_bg.wasm'],
      ['node_modules', '@kne', 'live-package', 'node_modules', '@swc', 'wasm-web', 'wasm_bg.wasm'],
      ['node_modules', '@kne', 'runtime-compiler', 'node_modules', '@swc', 'wasm-web', 'wasm_bg.wasm']
    ];
    const swcWasm = wasmCandidates.map(parts => path.join(root, ...parts)).find(candidate => fs.existsSync(candidate));
    if (swcWasm) {
      fs.copyFileSync(swcWasm, path.join(examplePublic, 'live-component-sandbox.wasm'));
    }
  }
  console.log(`Built sandbox runtime: ${outFile}`);
};

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
