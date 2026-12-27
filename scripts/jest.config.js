const path = require('path');

const rootDir = path.resolve(__dirname, '..');
const exampleModules = path.join(rootDir, 'example', 'node_modules');

module.exports = {
  rootDir,
  testEnvironment: 'jsdom',
  testMatch: ['<rootDir>/src/**/*iframe*.test.js'],
  transform: {
    '^.+\\.[jt]sx?$': [path.join(exampleModules, 'babel-jest'), { presets: [[path.join(exampleModules, 'babel-preset-react-app'), { runtime: 'automatic' }]] }]
  },
  moduleNameMapper: {
    '\\.(css|scss)$': path.join(exampleModules, 'identity-obj-proxy')
  }
};
