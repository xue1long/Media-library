// 探测这个地址上是不是已经有一个 Atlas 在跑（退出码 0 = 在跑，1 = 没跑）。
// run.bat 用它区分「已经在跑」和「端口空着」；光看端口不够，别的本地服务也会占 7788。
import http from 'node:http';

const url = (process.argv[2] || '').replace(/\/$/, '');

const up = await new Promise((resolve) => {
  const req = http.get(url + '/api/bootstrap', { timeout: 1500 }, (res) => {
    let body = '';
    res.on('data', (chunk) => { body += chunk; });
    res.on('end', () => resolve(res.statusCode === 200 && body.includes('schemaVersion')));
  });
  req.on('timeout', () => req.destroy());
  req.on('error', () => resolve(false));
});

process.exit(up ? 0 : 1);
