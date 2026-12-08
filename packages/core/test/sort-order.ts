import assert from 'node:assert/strict';
import { entryScore, sortFiles } from '../src/discover.ts';
import type { FileEntry } from '../src/index.ts';

function entry(relPath: string, mtimeMs = 0): FileEntry {
  const name = relPath.split('/').pop() ?? relPath;
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  return {
    path: `/virtual/${relPath}`, relPath, name, ext, lang: ext.toUpperCase(),
    sizeBytes: 1, rawLines: 1, mtimeMs, encoding: 'UTF-8', included: true, entryScore: entryScore(name),
  };
}
const order = (paths: string[], mode: 'entry' | 'mtime' = 'entry') => sortFiles(paths.map((p, i) => entry(p, i)), mode).map((f) => f.relPath);

// —— Spring Boot：Application 入口首位，同包连续，包装脚本最后 ——
const spring = order([
  'mvnw.cmd',
  'src/main/java/com/acme/web/UserController.java',
  'src/main/java/com/acme/service/impl/UserServiceImpl.java',
  'src/main/java/com/acme/DemoApplication.java',
  'src/main/java/com/acme/service/UserService.java',
  'src/test/java/com/acme/DemoApplicationTests.java',
  'src/main/java/com/acme/web/OrderController.java',
  'src/main/java/com/acme/service/OrderService.java',
  'gradlew.bat',
]);
assert.equal(spring[0], 'src/main/java/com/acme/DemoApplication.java', '*Application.java 应排在首位');
assert.ok(spring.slice(-2).every((p) => p === 'mvnw.cmd' || p === 'gradlew.bat'), '构建包装脚本排在普通源码之后');
assert.deepEqual(spring.slice(1, -2), [
  'src/main/java/com/acme/service/OrderService.java',
  'src/main/java/com/acme/service/UserService.java',
  'src/main/java/com/acme/service/impl/UserServiceImpl.java',
  'src/main/java/com/acme/web/OrderController.java',
  'src/main/java/com/acme/web/UserController.java',
  'src/test/java/com/acme/DemoApplicationTests.java',
], '非入口文件按目录树先序聚拢，同一包连续，父目录文件先于子目录');
assert.equal(entryScore('DemoApplicationTests.java'), 0, '测试类不是入口');
assert.ok(entryScore('Program.cs') > 0, 'Program.cs 是入口');

// —— Electron monorepo：主进程入口先于渲染进程入口 ——
const electron = order([
  'packages/app/src/renderer/src/main.tsx',
  'packages/app/src/preload/index.ts',
  'packages/app/src/main/pipeline.ts',
  'packages/app/src/main/index.ts',
  'packages/app/src/renderer/src/App.tsx',
  'packages/core/src/index.ts',
]);
assert.ok(
  electron.indexOf('packages/app/src/main/index.ts') < electron.indexOf('packages/app/src/renderer/src/main.tsx'),
  `主进程入口应先于渲染进程入口：${electron.join(', ')}`,
);
assert.equal(electron[0], 'packages/app/src/main/index.ts');
assert.ok(electron.indexOf('packages/core/src/index.ts') < electron.indexOf('packages/app/src/preload/index.ts'), '辅助目录入口靠后');

// —— 多层目录：不再按全局深度打散同一目录 ——
const nested = order(['b/z.py', 'a/x/deep.py', 'a/y.py', 'a/b.py', 'root.py', 'b/a.py']);
assert.deepEqual(nested, ['root.py', 'a/b.py', 'a/y.py', 'a/x/deep.py', 'b/a.py', 'b/z.py']);

// —— mtime 模式保持不变 ——
assert.deepEqual(order(['c.ts', 'mvnw.cmd', 'main.ts'], 'mtime'), ['c.ts', 'mvnw.cmd', 'main.ts']);

console.log('✅ sort order 全部通过');
