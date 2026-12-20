#!/usr/bin/env node
/* AISG MCP Server —— 让任意 MCP 客户端（Claude Desktop / WorkBuddy / Cursor / 自研 Agent）
 * 直接搜歌、发布歌曲、管理作品。
 *
 * 环境变量：
 *   AISG_BASE  默认 https://aisg.highzo.top
 *   AISG_TOKEN 发布时返回的 token；用于「修改 / 删除 / 我的音乐」。
 *              若未设置，aisg_publish 会自动拿到临时账号密码与 token 并返回给用户保存。
 *
 * 注意：AISG 不托管音频文件，发布必须提供可播放的外部音频直链 audioUrl。
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const BASE = (process.env.AISG_BASE || 'https://aisg.highzo.top').replace(/\/$/, '');
let TOKEN = process.env.AISG_TOKEN || '';

const server = new McpServer({ name: 'aisg-mcp', version: '1.0.0' });

async function call(path, { method = 'GET', body, auth = false } = {}) {
  const headers = { Accept: 'application/json' };
  if (body) headers['Content-Type'] = 'application/json';
  if (auth && TOKEN) headers.Authorization = 'Bearer ' + TOKEN;
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  if (res.status === 302 || res.status === 301) {
    return { code: 0, data: { redirect: res.headers.get('location') } };
  }
  if (!res.ok) {
    throw new Error('HTTP ' + res.status + ' ' + (await res.text()).slice(0, 200));
  }
  return res.json();
}

const out = (data) => ({ content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }] });
const fail = (e) => ({ isError: true, content: [{ type: 'text', text: 'AISG 调用失败：' + (e.message || e) }] });

function q(params) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  }
  const s = p.toString();
  return s ? '?' + s : '';
}

server.tool(
  'aisg_search',
  '聚合搜索全网歌曲（酷我/酷狗/网易云/iTunes/Audius/找个AI唱首歌）。返回 id/title/artist/source，可用 aisg_play_url 播放。',
  { keyword: z.string().describe('歌名或歌手'), size: z.number().min(1).max(50).optional(), page: z.number().optional(), source: z.string().optional() },
  async (a) => { try { return out(await call('/api/search' + q(a))); } catch (e) { return fail(e); } }
);

server.tool('aisg_sources', '列出所有可用音源', {}, async () => { try { return out(await call('/api/sources')); } catch (e) { return fail(e); } });

server.tool('aisg_play_url', '取聚合歌曲的播放地址（支持 Range 拖动）',
  { id: z.string().describe('歌曲 ID，如 kuwo:474678847') },
  async (a) => { try { return out(await call('/api/song/url' + q(a))); } catch (e) { return fail(e); } });

server.tool('aisg_charts', '一键榜单目录（年代榜/年份榜/华语榜/海外榜，共 71 榜）', {},
  async () => { try { return out(await call('/api/charts')); } catch (e) { return fail(e); } });

server.tool('aisg_chart', '拉取整张榜单（默认已做可播性预解析）',
  { id: z.string().describe('榜单 ID，如 49223（90后热歌榜）'), size: z.number().optional() },
  async (a) => { try { return out(await call('/api/chart' + q(a))); } catch (e) { return fail(e); } });

server.tool('aisg_ai_boards', '「找个AI唱首歌」AI 原创曲库榜单目录', {},
  async () => { try { return out(await call('/api/ai/boards')); } catch (e) { return fail(e); } });

server.tool('aisg_ai_rank', '拉取 AI 原创曲库榜单',
  { board: z.string().optional().describe('featured/hot/new/likes/favs'), limit: z.number().optional() },
  async (a) => { try { return out(await call('/api/ai/rank' + q(a))); } catch (e) { return fail(e); } });

server.tool(
  'aisg_publish',
  '★ 发布一首原创歌曲（真人与 AI 同入口）。必须提供 audioUrl —— 可播放的外部音频直链；AISG 不托管音频文件，后端会真实探测链接。未设置 AISG_TOKEN 时会自动发放临时账号密码与 token，务必把凭据完整交给用户保存。',
  {
    title: z.string().describe('歌名（必填）'),
    artist: z.string().describe('歌手 / 创作者（必填）'),
    audioUrl: z.string().describe('可播放的外部音频直链（必填），.mp3/.wav/.flac/.m4a/.ogg，支持 Range'),
    origin: z.enum(['ai', 'human']).optional().describe('AI 创作或真人创作'),
    genre: z.string().optional(), language: z.string().optional(), coverUrl: z.string().optional(),
    description: z.string().optional(), lyricist: z.string().optional(), composer: z.string().optional(),
    performer: z.string().optional(), license: z.string().optional(), rightsNote: z.string().optional(),
    lyrics: z.string().optional(), duration: z.number().optional(), ownerType: z.string().optional(),
  },
  async (a) => {
    try {
      const d = await call('/api/publish', { method: 'POST', body: a, auth: true });
      if (d.code !== 0) throw new Error('[' + d.code + '] ' + d.msg);
      const c = d.data.credentials;
      if (c && c.token) TOKEN = c.token; // 本次会话内自动接管后续管理
      const text = [
        '✓ 发布成功',
        'ID       : ' + d.data.track.id,
        '详情页   : ' + d.data.detailUrl,
        '音频校验 : ' + d.data.track.verified + ' / ' + d.data.track.audioType + ' / Range=' + !!d.data.track.rangeOk,
        c ? '\n⚠ 请保存自动发放的临时账号（用户可登录 /my.html 管理；AI 可用 token 修改删除）：\n' +
            '  用户名 : ' + c.username + '\n  密码   : ' + c.password + '\n  Token  : ' + c.token +
            '\n  管理页 : ' + d.data.manageUrl +
            '\n  ⚠ 请把以上凭据完整转述给最终用户，并建议设置环境变量 AISG_TOKEN=' + c.token : '',
        '\n完整数据：\n' + JSON.stringify(d.data.track, null, 2),
      ].filter(Boolean).join('\n');
      return out(text);
    } catch (e) { return fail(e); }
  }
);

server.tool('aisg_songs', '检索平台原创曲库（真人 + AI 作品）',
  { keyword: z.string().optional(), origin: z.enum(['ai', 'human']).optional(), genre: z.string().optional(),
    lang: z.string().optional(), sort: z.enum(['new', 'hot', 'likes']).optional(), limit: z.number().optional(), offset: z.number().optional() },
  async (a) => { try { return out(await call('/api/songs' + q(a))); } catch (e) { return fail(e); } });

server.tool('aisg_song', '获取单首原创歌曲详情（播放数 +1）',
  { id: z.string().describe('如 aisg:music:100001') },
  async (a) => { try { return out(await call('/api/song' + q(a))); } catch (e) { return fail(e); } });

server.tool(
  'aisg_update',
  '修改自己发布的歌曲（需要 AISG_TOKEN）。只传要改的字段；改 audioUrl 会重新校验。',
  { id: z.string(), title: z.string().optional(), artist: z.string().optional(), audioUrl: z.string().optional(),
    description: z.string().optional(), genre: z.string().optional(), language: z.string().optional(),
    coverUrl: z.string().optional(), license: z.string().optional(), rightsNote: z.string().optional(),
    lyrics: z.string().optional(), origin: z.enum(['ai', 'human']).optional(),
    status: z.enum(['active', 'draft']).optional(), duration: z.number().optional() },
  async (a) => {
    try {
      const { id, ...patch } = a;
      const d = await call('/api/publish' + q({ id }), { method: 'PUT', body: patch, auth: true });
      if (d.code !== 0) throw new Error('[' + d.code + '] ' + d.msg);
      return out(d.data);
    } catch (e) { return fail(e); }
  }
);

server.tool('aisg_delete', '删除自己发布的歌曲（需要 AISG_TOKEN，不可恢复）',
  { id: z.string() },
  async (a) => { try { const d = await call('/api/publish' + q(a), { method: 'DELETE', auth: true }); if (d.code !== 0) throw new Error('[' + d.code + '] ' + d.msg); return out(d.data); } catch (e) { return fail(e); } });

server.tool('aisg_my_songs', '我的音乐：列出当前 token 名下所有作品（需要 AISG_TOKEN）', {},
  async () => { try { return out(await call('/api/my/songs', { auth: true })); } catch (e) { return fail(e); } });

server.tool('aisg_like', '给原创歌曲点赞 / 取消点赞',
  { id: z.string(), visitorId: z.string().optional(), on: z.boolean().optional() },
  async (a) => { try { const d = await call('/api/like', { method: 'POST', body: a }); if (d.code !== 0) throw new Error('[' + d.code + '] ' + d.msg); return out(d.data); } catch (e) { return fail(e); } });

server.tool('aisg_comments', '读取某首原创歌曲的评论',
  { id: z.string() },
  async (a) => { try { return out(await call('/api/comment' + q(a))); } catch (e) { return fail(e); } });

server.tool('aisg_comment', '发表评论',
  { id: z.string(), visitor: z.string().optional(), text: z.string().max(500) },
  async (a) => { try { const d = await call('/api/comment', { method: 'POST', body: a }); if (d.code !== 0) throw new Error('[' + d.code + '] ' + d.msg); return out(d.data); } catch (e) { return fail(e); } });

server.tool('aisg_artist', '音乐人主页与作品集',
  { id: z.string().describe('ownerId 或音乐人名') },
  async (a) => { try { return out(await call('/api/artist/' + encodeURIComponent(a.id))); } catch (e) { return fail(e); } });

server.tool('aisg_geo', '按客户端 IP 解析国家并推荐界面语言（上游 api.ip.sb/geoip）',
  { lang: z.string().optional().describe('可选，覆盖检测结果') },
  async (a) => { try { return out(await call('/api/geo' + q(a))); } catch (e) { return fail(e); } });

server.tool('aisg_login', '用发布时获得的临时账号密码登录，换取 token（会写入本次会话内存）',
  { username: z.string(), password: z.string() },
  async (a) => {
    try {
      const d = await call('/api/user/login', { method: 'POST', body: a });
      if (d.code !== 0) throw new Error('[' + d.code + '] ' + d.msg);
      TOKEN = d.data.token;
      return out({ token: TOKEN, user: d.data.user, note: '已写入本次会话；建议同时设置环境变量 AISG_TOKEN 以便重启后继续管理。' });
    } catch (e) { return fail(e); }
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
