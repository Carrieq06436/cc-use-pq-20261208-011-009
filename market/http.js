import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {gzipSync,brotliCompressSync} from 'node:zlib';
import {catalogueWithExtra} from './catalog.js';
import {demand, identity, MarketError} from './contract.js';
import {options} from './delivery.js';
import {openLedger} from './ledger.js';
import {dispatchSheet} from './manifest.js';
import {createNoticeBoard} from './notices.js';
import {shell} from '../web/shell.js';

function send(response,status,type,body,headers={}) {
  const bytes = Buffer.from(body);
  response.writeHead(status,{
    'Content-Type':type,'Content-Length':bytes.length,'X-Content-Type-Options':'nosniff',
    'Cache-Control':'no-store',...headers,
  });
  response.end(bytes);
}

function json(response,status,body) {
  send(response,status,'application/json; charset=utf-8',JSON.stringify(body));
}

async function body(request) {
  demand(request.headers['content-type']?.split(';')[0] === 'application/json',
    415,'CONTENT_TYPE','请发送 JSON');
  let length = 0;
  const pieces = [];
  for await (const part of request) {
    length += part.length;
    if (length <= 10000) pieces.push(part);
  }
  demand(length <= 10000,413,'BODY_SIZE','请求超过大小上限');
  try {
    return JSON.parse(Buffer.concat(pieces).toString('utf8'));
  } catch {
    throw new MarketError(400,'INVALID_JSON','无法读取采购信息');
  }
}

async function assets(directory, manifest) {
  const files = new Map();
  for (const [name,size] of Object.entries(manifest.assets)) {
    const raw = await readFile(join(directory,name));
    if (raw.length !== size.bytes) throw new Error('发布文件长度与清单不同');
    files.set('/assets/'+name,{
      raw,compressed:{gzip:gzipSync(raw),br:brotliCompressSync(raw)},type:size.type,
    });
  }
  return files;
}

function sendAsset(request,response,asset) {
  const offered = String(request.headers['accept-encoding'] ?? '');
  const weights = new Map(offered.split(',').map(entry => {
    const [name,...values] = entry.trim().split(';');
    const param = values.find(value => value.trim().startsWith('q='));
    return [name,param ? Number(param.trim().slice(2)) : 1];
  }));
  const types = ['br','gzip'].filter(name => weights.get(name)>0);
  types.sort((a,b) => weights.get(b)-weights.get(a));
  const encoding = types[0];
  const content = encoding ? asset.compressed[encoding] : asset.raw;
  send(response,200,asset.type,content,{
    Vary:'Accept-Encoding','Cache-Control':'public, max-age=31536000, immutable',
    ...(encoding ? {'Content-Encoding':encoding} : {}),
  });
}

export async function startMarket(directory,{port=0, extra=0, archive, persist, board = createNoticeBoard()} = {}) {
  const manifest = JSON.parse(await readFile(join(directory,'manifest.json'),'utf8'));
  const catalog = catalogueWithExtra(extra);
  const ledger = await openLedger(catalog,{file:archive,persist,board});
  const staticFiles = await assets(directory,manifest);
  const requests = [];
  const sockets = new Set();

  async function get(request,response,url) {
    const asset = staticFiles.get(url.pathname);
    if (asset) {
      sendAsset(request,response,asset);
      return;
    }
    if (url.pathname === '/') {
      send(response,200,'text/html; charset=utf-8',shell(manifest),{
        'Content-Security-Policy':"default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
        'X-Release':manifest.id,
      });
    } else if (url.pathname === '/api/catalog') {
      json(response,200,{records:catalog.browse({group:url.searchParams.get('group') ?? '',
        query:url.searchParams.get('q') ?? ''})});
    } else if (url.pathname.startsWith('/api/product/')) {
      json(response,200,ledger.inspect(identity(url.pathname.slice(13),'商品编号')));
    } else if (url.pathname === '/api/delivery') {
      json(response,200,{destinations:options(),notices:board.list()});
    } else if (url.pathname.startsWith('/api/order/')) {
      json(response,200,ledger.lookup(identity(url.pathname.slice(11),'确认编号')));
    } else if (url.pathname.startsWith('/api/packing/')) {
      const id = identity(url.pathname.slice('/api/packing/'.length),'确认编号');
      const receipt = ledger.lookup(id);
      send(response,200,'text/csv; charset=utf-8',dispatchSheet(receipt),{
        'Content-Disposition':'attachment; filename="'+receipt.number+'.csv"',
      });
    } else if (url.pathname === '/favicon.ico') {
      response.writeHead(204);
      response.end();
    } else {
      throw new MarketError(404,'NOT_FOUND','找不到此页面或商品');
    }
  }

  const server = http.createServer(async (request,response) => {
    const url = new URL(request.url,'http://127.0.0.1');
    response.once('finish',() => {
      requests.push({method:request.method,path:url.pathname,status:response.statusCode,
        bytes:Number(response.getHeader('Content-Length') ?? 0)});
    });
    try {
      if (request.method === 'GET') await get(request,response,url);
      else if (request.method === 'POST' && url.pathname === '/api/quote') {
        json(response,200,ledger.price(await body(request)));
      } else if (request.method === 'POST' && url.pathname === '/api/orders') {
        const receipt = await ledger.confirm(await body(request));
        json(response,receipt.repeated ? 200 : 201,receipt);
      } else if (request.method === 'POST' && url.pathname === '/api/rearrange/preview') {
        json(response,200,await ledger.preview(await body(request)));
      } else if (request.method === 'POST' && url.pathname === '/api/rearrange') {
        const receipt = await ledger.rearrange(await body(request));
        json(response,receipt.repeated ? 200 : 201,receipt);
      } else if (request.method === 'POST' && url.pathname === '/api/admin/notices') {
        json(response,200,board.add(await body(request)));
      } else if (request.method === 'DELETE' && url.pathname === '/api/admin/notices') {
        json(response,200,board.clear());
      } else throw new MarketError(405,'METHOD','此操作不受支持');
    } catch (error) {
      const known = error instanceof MarketError;
      json(response,known ? error.status : 500,{
        message:known ? error.message : '目前无法保存处理结果',
        code:known ? error.code : 'SERVICE_ERROR',
        ...(known && error.detail ? {detail:error.detail} : {}),
      });
    }
  });
  server.on('connection',socket => {
    sockets.add(socket);
    socket.once('close',() => sockets.delete(socket));
  });
  await new Promise((done,fail) => {
    server.once('error',fail);
    server.listen(port,'127.0.0.1',done);
  });
  return {
    url:'http://127.0.0.1:'+server.address().port,manifest,ledger,board,requests,
    async close() {
      const closed = new Promise(done => server.close(done));
      for (const socket of sockets) socket.destroy();
      await closed;
    },
  };
}
